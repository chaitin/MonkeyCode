import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { startMcpServer } from '../src/mcp-server.ts'
import { liveRuntime, newSession, prompt, registerCapability, requireEngine, resourceItems, toolNames } from './harness.ts'

// 专家包在真引擎里：能力带来的专家包（内置设计专家）和本机编出来的专家都要被引擎接受，
// 专家的提示词、规则、技能与内置工具白名单真的到模型那一轮，普通会话不受影响，重开后身份还在。

const DESIGN_EXPERT = fileURLToPath(new URL('../../design-expert/', import.meta.url))
const DESIGN_EXPERT_ID = 'monkeyai-design'

test('an expert package brought by a capability (the bundled design expert) is accepted by the real engine', { timeout: 120_000 }, async (t) => {
  if (!requireEngine(t)) return
  const live = await liveRuntime(t, { turn: () => 'Done.' })
  // 设计能力在清单里给出的专家目录；runtime 只认目录与清单声明的工具，不认识设计
  const bundle = JSON.parse(readFileSync(join(DESIGN_EXPERT, 'bundle.json'), 'utf8')) as { requires: { host_tools: string[] } }
  const mcp = await startMcpServer(bundle.requires.host_tools)
  t.after(() => mcp.close())
  await registerCapability(live.rt, {
    schema_version: 1,
    kind: 'capability',
    id: 'design',
    version: '1.0.0',
    provides: {
      mcp: [
        { name: 'monkeyai-canvas', url: mcp.base + '/mcp/canvas', headers: {}, agent: true, tools: bundle.requires.host_tools },
        { name: 'monkeyai-media', url: mcp.base + '/mcp/media', headers: {}, agent: true, tools: ['media_generate_image'] },
      ],
      experts: [{ id: DESIGN_EXPERT_ID, path: DESIGN_EXPERT }],
    },
    session: { profiles: { default: {} } },
  })
  await live.page.request('_monkeyai/config/sync', {})
  const created = await newSession(live.page, live.rt, { profile: DESIGN_EXPERT_ID, capabilities: { design: {} } })
  assert.equal(created._meta?.expertId, DESIGN_EXPERT_ID)
  const skills = (await resourceItems(live.page, created.sessionId)).filter((item) => item.kind === 'skill')
  for (const name of ['canvas-workflow', 'poster-design', 'craft-typography']) assert.ok(skills.some((item) => item.name === name && item.available), `${name} is available`)
  assert.ok(!skills.some((item) => item.reason === 'duplicate_skill_name'))
})

test('a local expert supplies its prompt, rules, skills and tool whitelist to the real engine and keeps its identity when reopened', { timeout: 120_000 }, async (t) => {
  if (!requireEngine(t)) return
  const live = await liveRuntime(t, { turn: () => 'Done.' })
  const skillDir = join(live.rt.root, 'skill-source')
  mkdirSync(skillDir, { recursive: true })
  writeFileSync(join(skillDir, 'SKILL.md'), '---\nname: review\ndescription: Inspect changes carefully\n---\nReview instructions.')
  await live.page.request('_monkeyai/config/skills/import', { path: skillDir })
  await live.page.request('_monkeyai/config/rules/set', { content: 'EXPERT_RULE_MARKER' })
  await live.page.request('_monkeyai/config/experts/set', { experts: [{ id: 'reviewer', name: 'Reviewer', description: 'Review', prompt: 'EXPERT_PROMPT_MARKER', default_model: '', builtin_tools: { whitelist: ['Read'] }, skill_ids: ['skill/local/review'], rule_ids: ['local/my-rules'], connectors: [] }] })

  const created = await newSession(live.page, live.rt, { profile: 'reviewer' })
  assert.equal(created._meta?.expertId, 'reviewer')
  const items = await resourceItems(live.page, created.sessionId)
  assert.ok(items.some((item) => item.kind === 'skill' && item.name === 'review' && item.available))
  assert.ok(!items.some((item) => item.reason === 'duplicate_skill_name'), 'an expert dependency is not also submitted as an optional skill')
  assert.equal((await prompt(live.page, created.sessionId, 'Review this project.')).stopReason, 'end_turn')
  const first = live.model.requests[0]!
  assert.match(JSON.stringify(first.messages), /EXPERT_PROMPT_MARKER/)
  assert.match(JSON.stringify(first.messages), /EXPERT_RULE_MARKER/)
  assert.ok(toolNames(first).includes('Read'))
  assert.ok(!toolNames(first).includes('Bash'), 'the whitelist keeps the other builtin tools out')

  await live.page.request('session/close', { sessionId: created.sessionId })
  await live.page.request('session/load', { sessionId: created.sessionId, cwd: live.rt.workspace, mcpServers: [] })
  const history = await live.page.request<{ session: { expertId?: string } }>('_monkeyai/session/messages', { sessionId: created.sessionId })
  assert.equal(history.session.expertId, 'reviewer')

  // 普通会话：空的内置工具策略继承宿主工具，专家的规则不外溢
  const normal = await newSession(live.page, live.rt)
  await prompt(live.page, normal.sessionId, 'Say done.')
  const last = live.model.requests.at(-1)!
  assert.ok(toolNames(last).includes(process.platform === 'win32' ? 'Cmd' : 'Bash'), 'an empty builtin policy inherits host tools')
  assert.ok(!JSON.stringify(last.messages).includes('EXPERT_RULE_MARKER'), 'expert rules stay scoped to the expert')
  assert.deepEqual(live.model.errors, [])
})

// 专家固定的技能用 "/名字" 点名：关闭会话后直接再发（会话从磁盘恢复、还没激活），也要按专家的技能认，不能当成没启用的普通技能拒掉
test('an expert skill command still works after the session is closed and prompted again before it is reactivated', { timeout: 120_000 }, async (t) => {
  if (!requireEngine(t)) return
  const live = await liveRuntime(t, { turn: () => 'Done.' })
  const skillDir = join(live.rt.root, 'skill-source')
  mkdirSync(skillDir, { recursive: true })
  writeFileSync(join(skillDir, 'SKILL.md'), '---\nname: review\ndescription: Inspect changes carefully\n---\nREVIEW_SKILL_BODY')
  await live.page.request('_monkeyai/config/skills/import', { path: skillDir })
  await live.page.request('_monkeyai/config/experts/set', { experts: [{ id: 'reviewer', name: 'Reviewer', description: 'Review', prompt: 'EXPERT_PROMPT_MARKER', default_model: '', builtin_tools: {}, skill_ids: ['skill/local/review'], rule_ids: [], connectors: [] }] })
  const created = await newSession(live.page, live.rt, { profile: 'reviewer' })
  const reachedModel = (from: number) => live.model.requests.slice(from).some((request) => JSON.stringify(request.messages).includes('REVIEW_SKILL_BODY'))

  let before = live.model.requests.length
  assert.equal((await prompt(live.page, created.sessionId, '/review examine diff')).stopReason, 'end_turn')
  assert.ok(reachedModel(before), 'the skill the user named ran in the first turn')

  await live.page.request('session/close', { sessionId: created.sessionId })
  before = live.model.requests.length
  const again = await live.page.call('session/prompt', { sessionId: created.sessionId, prompt: [{ type: 'text', text: '/review examine diff again' }] })
  assert.ok('result' in again, `the reopened session refused its own expert skill: ${JSON.stringify(again)}`)
  assert.equal((again.result as { stopReason: string }).stopReason, 'end_turn')
  assert.ok(reachedModel(before), 'the skill ran again after the session was restored')
  assert.deepEqual(live.model.errors, [])
})
