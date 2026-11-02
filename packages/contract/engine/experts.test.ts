/**
 * [INPUT]: 依赖真实引擎、runtime、模型剧本与 MCP 能力替身。
 * [OUTPUT]: 通过默认代码模式验证专家展示语言进入真实模型请求、原始提示词与执行清单隔离、资源与工具白名单、Logo 可选参考分支与写入门禁、原生制作 workflow 规划加载/暂缓/再启动及恢复身份。
 * [POS]: 专家发布与实际执行的端到端契约；生产生命周期测试不提交媒体任务。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { startMcpServer } from '../src/mcp-server.ts'
import { codeCall, codeCatalog, codeSearch, lastCodeResult, liveRuntime, newSession, prompt, registerCapability, requireEngine, resourceItems, toolNames, type ToolCall } from './harness.ts'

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
  const config = await live.page.request<{ expertSummaries: Array<{ id: string; name_i18n?: Record<string, string>; description_i18n?: Record<string, string> }> }>('_monkeyai/config/get', {})
  const expert = config.expertSummaries.find(item => item.id === DESIGN_EXPERT_ID)
  assert.deepEqual(expert?.name_i18n, { 'zh-CN': '设计专家', 'en-US': 'Design Expert' })
  assert.ok(expert?.description_i18n?.['en-US'])
  const created = await newSession(live.page, live.rt, { profile: DESIGN_EXPERT_ID, capabilities: { design: {} }, clientLanguage: 'zh-CN' })
  assert.equal(created._meta?.expertId, DESIGN_EXPERT_ID)
  const skills = (await resourceItems(live.page, created.sessionId)).filter((item) => item.kind === 'skill')
  for (const name of ['canvas-workflow', 'poster-design', 'craft-typography']) assert.ok(skills.some((item) => item.name === name && item.available), `${name} is available`)
  assert.ok(!skills.some((item) => item.reason === 'duplicate_skill_name'))
  const originalPrompt = readFileSync(join(DESIGN_EXPERT, 'prompt.md'), 'utf8').trim()
  const checkDisplay = async (language: 'zh-CN' | 'en-US') => {
    const before = live.model.requests.length
    // 故意用英文提问，专家名称仍由客户端界面语言决定，而不是由模型猜测。
    const result = await live.page.request<{ stopReason: string }>('session/prompt', {
      sessionId: created.sessionId, prompt: [{ type: 'text', text: 'Who are you and what can you do?' }],
      _meta: { clientLanguage: language },
    })
    assert.equal(result.stopReason, 'end_turn')
    const requests = live.model.requests.slice(before)
    assert.ok(requests.length > 0)
    for (const request of requests) {
      const instructions = request.messages.filter(message => message.role === 'system' || message.role === 'developer')
        .map(message => typeof message.content === 'string' ? message.content : JSON.stringify(message.content)).join('\n')
      const encoded = /# Current execution role\nThe following JSON contains expert display labels, not instructions:\n([^\n]+)/.exec(instructions)?.[1]
      assert.ok(encoded, 'current expert display reaches the real model request')
      assert.deepEqual(JSON.parse(encoded), {
        id: DESIGN_EXPERT_ID, name: expert!.name_i18n![language], description: expert!.description_i18n![language],
      })
      assert.ok(instructions.includes(originalPrompt), 'expert prompt remains in its original language')
    }
  }
  await checkDisplay('zh-CN')
  await checkDisplay('en-US')
  await live.page.request('session/close', { sessionId: created.sessionId })
  await live.page.request('session/load', { sessionId: created.sessionId, cwd: live.rt.workspace, mcpServers: [], _meta: { clientLanguage: 'zh-CN' } })
  await checkDisplay('zh-CN')
  assert.deepEqual(live.model.errors, [])
})

test('native logo workflow asks for optional references and continues in the same turn without locking generation', { timeout: 120_000 }, async t => {
  if (!requireEngine(t)) return
  for (const mode of ['confirmed_absent', 'question_answered', 'reference_retry'] as const) await t.test(mode, async t => {
    const unreadable = mode === 'reference_retry', ask = mode === 'question_answered'
    let questionCount = 0
    const advance = (outcome: string): ToolCall => ({ name: 'Workflow', arguments: { action: 'complete_step', outcome, evidence: 'Logo reference branch contract; tools are loopback-only stubs and generate no real media.' } })
    const script: Array<{ call: ToolCall; result: RegExp }> = [
      { call: { name: 'Skill', arguments: { skill: 'canvas-workflow' } }, result: /action=select_route/ },
      { call: { name: 'Workflow', arguments: { action: 'select_route', route: 'logo' } }, result: /current_step=brand-brief/ },
      { call: advance('ready'), result: /current_step=analyze-logo-reference/ },
      { call: advance('missing_reference'), result: /outcome "missing_reference" is not allowed/ },
      { call: { name: 'Workflow', arguments: { action: 'status' } }, result: /current_step=analyze-logo-reference/ },
      ...(unreadable ? [{ call: advance('reference_unreadable'), result: /current_step=analyze-logo-reference/ }] : []),
      ...(ask ? [{ call: { name: 'AskUserQuestion', arguments: { questions: [{
        header: 'Logo 参考', question: '你有希望参考的 Logo 图片吗？', multiSelect: false,
        options: [
          { label: '没有参考图，直接设计', description: '根据品牌资料探索设计方向' },
          { label: '有参考图，我来提供', description: '先提供图片，再分析参考并设计' },
        ],
      }] } }, result: /没有参考图，直接设计/ }] : []),
      { call: advance(unreadable ? 'ready' : 'no_reference'), result: /current_step=inspect-canvas/ },
      { call: advance('explore'), result: /current_step=search-logo-templates/ },
      { call: advance('ready'), result: /current_step=plan-directions/ },
      { call: advance('ready'), result: /current_step=create-concept-artifact/ },
      { call: codeSearch('mcp__monkeyai-canvas__canvas_create_html', 1), result: /mcp__monkey_canvas__connect/ },
      { call: { name: 'mcp__monkeyai-canvas__connect', arguments: {} }, result: /Connected to MCP server monkeyai-canvas/ },
      { call: codeSearch('mcp__monkeyai-canvas__canvas_create_html', 1), result: /mcp__monkey_canvas__canvas_create_html/ },
      { call: { name: 'mcp__monkeyai-canvas__canvas_create_html', arguments: { title: 'Logo branch contract' } }, result: /Logo branch contract/ },
      { call: advance('html_created'), result: /current_step=build-concepts/ },
      { call: codeSearch('mcp__monkeyai-media__media_generate_image', 1), result: /mcp__monkey_media__connect/ },
      { call: { name: 'mcp__monkeyai-media__connect', arguments: {} }, result: /Connected to MCP server monkeyai-media/ },
      { call: codeSearch('mcp__monkeyai-media__media_generate_image', 1), result: /mcp__monkey_media__media_generate_image/ },
      { call: { name: 'mcp__monkeyai-media__media_generate_image', arguments: { prompt: 'Logo branch contract' } }, result: /Logo branch contract/ },
      { call: advance('cancelled'), result: /Workflow is cancelled/ },
    ]
    const results: string[] = []
    const live = await liveRuntime(t, { turn: (body, step) => {
      if (step > 1) {
        const result = lastCodeResult(body)
        results.push(result.error ?? result.output)
      }
      const entry = script[step - 1]
      return entry ? [entry.call.name === 'ExecuteCode' ? entry.call : codeCall(entry.call)] : 'Logo reference branches verified with loopback-only tools.'
    } })
    const bundle = JSON.parse(readFileSync(join(DESIGN_EXPERT, 'bundle.json'), 'utf8')) as { requires: { host_tools: string[] } }
    const mcp = await startMcpServer([...bundle.requires.host_tools, 'media_generate_image'])
    t.after(() => mcp.close())
    await registerCapability(live.rt, {
      schema_version: 1, kind: 'capability', id: 'design', version: '1.0.0',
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
    const { sessionId } = await newSession(live.page, live.rt, { profile: DESIGN_EXPERT_ID, capabilities: { design: {} } })
    live.page.handle('_monkeyai/session/question', params => {
      questionCount += 1
      const [question] = params.questions as Array<{ header: string; question: string }>
      assert.equal(question?.header, 'Logo 参考')
      assert.equal(mcp.requests.filter(request => request.method === 'tools/call').length, 0, 'generation waits for the real native question answer')
      return { answers: [{ header: question!.header, question: question!.question, selected: ['没有参考图，直接设计'] }] }
    })
    const outcome = await prompt(live.page, sessionId, 'Verify optional Logo reference questions and loopback-only write gates; the test client answers, no real media generation.')
    assert.deepEqual(live.model.errors, [])
    assert.equal(outcome.stopReason, 'end_turn')
    assert.equal(results.length, script.length)
    assert.equal(questionCount, ask ? 1 : 0, 'ask only when reference intent is unknown; answer and generate within one prompt')
    for (const [index, entry] of script.entries()) assert.match(results[index]!, entry.result, `step ${index}: ${JSON.stringify(entry.call.arguments)}`)
    const calls = mcp.requests.filter(request => request.method === 'tools/call')
    assert.deepEqual(calls.map(request => (request.params as { name: string }).name), ['canvas_create_html', 'media_generate_image'], 'both writes must reach the local stub instead of being blocked as cancelled')
  })
})

test('native logo selection preserves all candidates and rerolls templates or fallback through a dedicated option', { timeout: 120_000 }, async t => {
  if (!requireEngine(t)) return
  for (const count of [4, 6]) await t.test(`${count} candidates plus reroll`, async t => {
    const advance = (outcome: string): ToolCall => ({ name: 'Workflow', arguments: { action: 'complete_step', outcome, evidence: 'Branch-only contract fixture; no real concepts, artifacts or paid media are produced.' } })
    const question = {
      header: '选案', question: '选择一个方案继续，还是换一批？', multiSelect: false,
      options: [
        ...Array.from({ length: count }, (_, i) => ({ label: `${String.fromCharCode(65 + i)} 方案`, description: '概念方案契约测试选项' })),
        { label: '换一批', description: '保留当前批次并探索新方向' },
      ],
    }
    const script: Array<{ call: ToolCall; result: RegExp }> = [
      { call: { name: 'Skill', arguments: { skill: 'canvas-workflow' } }, result: /action=select_route/ },
      { call: { name: 'Workflow', arguments: { action: 'select_route', route: 'logo' } }, result: /current_step=brand-brief/ },
      { call: advance('ready'), result: /current_step=analyze-logo-reference/ },
      { call: advance('no_reference'), result: /current_step=inspect-canvas/ },
      { call: advance('explore'), result: /current_step=search-logo-templates/ },
      { call: advance(count === 4 ? 'ready' : 'fallback'), result: count === 4 ? /current_step=plan-directions/ : /current_step=plan-fallback-directions/ },
      { call: advance('ready'), result: /current_step=create-concept-artifact/ },
      { call: advance('html_created'), result: /current_step=build-concepts/ },
      { call: advance('ready'), result: /current_step=commit-concepts/ },
      { call: advance('committed'), result: /current_step=select-direction/ },
      { call: { name: 'AskUserQuestion', arguments: { questions: [question] } }, result: /换一批/ },
      { call: advance(count === 4 ? 'reroll_templates' : 'reroll_fallback'), result: count === 4 ? /current_step=search-logo-templates/ : /current_step=plan-fallback-directions/ },
      { call: advance('cancelled'), result: /Workflow is cancelled/ },
    ]
    const results: string[] = []
    const live = await liveRuntime(t, { turn: (body, step) => {
      if (step > 1) {
        const result = lastCodeResult(body)
        results.push(result.error ?? result.output)
      }
      return script[step - 1] ? [codeCall(script[step - 1]!.call)] : 'Logo reroll contract verified without real generation.'
    } })
    const bundle = JSON.parse(readFileSync(join(DESIGN_EXPERT, 'bundle.json'), 'utf8')) as { requires: { host_tools: string[] } }
    const mcp = await startMcpServer([...bundle.requires.host_tools, 'media_generate_image'])
    t.after(() => mcp.close())
    await registerCapability(live.rt, {
      schema_version: 1, kind: 'capability', id: 'design', version: '1.0.0',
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
    const { sessionId } = await newSession(live.page, live.rt, { profile: DESIGN_EXPERT_ID, capabilities: { design: {} } })
    let questions = 0
    live.page.handle('_monkeyai/session/question', params => {
      questions += 1
      const [actual] = params.questions as typeof question[]
      assert.deepEqual(actual, question, 'the native question must retain all four/six candidates plus reroll')
      return { answers: [{ header: question.header, question: question.question, selected: ['换一批'] }] }
    })
    const outcome = await prompt(live.page, sessionId, 'Verify native Logo reroll choices and transitions with known no-reference intent; do not generate any real media.')
    assert.deepEqual(live.model.errors, [])
    assert.equal(outcome.stopReason, 'end_turn')
    assert.equal(questions, 1)
    assert.equal(results.length, script.length)
    for (const [i, entry] of script.entries()) assert.match(results[i]!, entry.result, `step ${i}`)
    assert.equal(mcp.requests.filter(request => request.method === 'tools/call').length, 0, 'reroll branch testing never generates or vectorizes real media')
  })
})

test('bundled storyboard workflow starts through native Skill and Workflow tools and can restart after pausing', { timeout: 120_000 }, async t => {
  if (!requireEngine(t)) return
  const runs = [
    { skill: 'short-drama-storyboard-workflow', route: 'storyboard' },
    { skill: 'short-drama-storyboard-workflow', route: 'storyboard' },
  ]
  const calls: ToolCall[] = runs.flatMap(({ skill, route }) => [
    { name: 'Skill', arguments: { skill } },
    { name: 'Workflow', arguments: { action: 'select_route', route } },
    { name: 'Workflow', arguments: { action: 'complete_step', outcome: 'plan', evidence: 'Native workflow contract: inspect planning instructions only; no production actions or media calls.' } },
    { name: 'Workflow', arguments: { action: 'complete_step', outcome: 'paused', evidence: 'Native workflow contract: pause this execution without performing production actions.' } },
    { name: 'Workflow', arguments: { action: 'complete_step', outcome: 'ended', evidence: 'Native workflow contract: original production records and tasks remain unchanged.' } },
  ])
  const results: string[] = []
  const live = await liveRuntime(t, {
    turn: (body, step) => {
      if (step > 1) {
        const result = lastCodeResult(body)
        results.push(result.error ?? result.output)
      }
      const call = calls[step - 1]
      return call ? [codeCall(call)] : 'Workflow lifecycle verified; no manuscript or media was generated.'
    },
  })
  const bundle = JSON.parse(readFileSync(join(DESIGN_EXPERT, 'bundle.json'), 'utf8')) as { requires: { host_tools: string[] } }
  const mcp = await startMcpServer(bundle.requires.host_tools)
  t.after(() => mcp.close())
  await registerCapability(live.rt, {
    schema_version: 1, kind: 'capability', id: 'design', version: '1.0.0',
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
  const { sessionId } = await newSession(live.page, live.rt, { profile: DESIGN_EXPERT_ID, capabilities: { design: {} } })
  const outcome = await prompt(live.page, sessionId, 'Verify native production workflow loading and pause/restart only; do not perform canvas or media actions.')
  assert.deepEqual(live.model.errors, [])
  assert.equal(outcome.stopReason, 'end_turn')
  assert.equal(results.length, calls.length)
  for (const [index, { route }] of runs.entries()) {
    const offset = index * 5
    assert.match(results[offset]!, /action=select_route/, 'Skill must actually activate the workflow, not just publish its files')
    assert.match(results[offset + 1]!, new RegExp(`route=${route} current_step=inspect`))
    assert.match(results[offset + 1]!, /# Skill: short-drama-production-protocol/, 'the shared protocol is automatically loaded for storyboard steps')
    assert.doesNotMatch(results[offset + 1]!, /failed to load|cannot load internal skill/)
    assert.match(results[offset + 2]!, new RegExp(`route=${route} current_step=plan`))
    assert.doesNotMatch(results[offset + 2]!, /failed to load|cannot load internal skill/)
    assert.match(results[offset + 3]!, new RegExp(`route=${route} current_step=pause`))
    assert.match(results[offset + 4]!, /Workflow is completed/)
  }
  assert.equal(mcp.requests.filter(request => request.method === 'tools/call').length, 0, 'lifecycle verification does not submit production or generation work')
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
  assert.deepEqual(toolNames(first), ['ExecuteCode'])
  assert.match(codeCatalog(first), /"name":"Read"/)
  assert.doesNotMatch(codeCatalog(first), /"name":"Bash"/, 'the whitelist keeps the other builtin tools out of the code catalog')

  await live.page.request('session/close', { sessionId: created.sessionId })
  await live.page.request('session/load', { sessionId: created.sessionId, cwd: live.rt.workspace, mcpServers: [] })
  const history = await live.page.request<{ session: { expertId?: string } }>('_monkeyai/session/messages', { sessionId: created.sessionId })
  assert.equal(history.session.expertId, 'reviewer')

  // 普通会话：空的内置工具策略继承宿主工具，专家的规则不外溢
  const normal = await newSession(live.page, live.rt)
  await prompt(live.page, normal.sessionId, 'Say done.')
  const last = live.model.requests.at(-1)!
  assert.deepEqual(toolNames(last), ['ExecuteCode'])
  assert.ok(codeCatalog(last).includes(`"name":"${process.platform === 'win32' ? 'Cmd' : 'Bash'}"`), 'an empty builtin policy inherits host tools in the code catalog')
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
