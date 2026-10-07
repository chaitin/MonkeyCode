import { installSkill } from '../test-helpers/skills.ts'
import { test, type TestContext } from 'node:test'
import assert from 'node:assert/strict'
import { createServer, type ServerResponse } from 'node:http'
import { existsSync, mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { OhmyagentEngine } from '../engines/ohmyagent/engine.ts'
import type { EngineResourceConfig, EngineTurnStopped } from '../engines/types.ts'
import { LocalConfig } from '../store/local-config.ts'
import { setExperts } from '../engines/ohmyagent/config.ts'
import { ResourceLibrary } from '../sync/resource-library.ts'

const platform = ({ darwin: 'mac', win32: 'win', linux: 'linux' } as Record<string, string>)[process.platform]
const binary = fileURLToPath(new URL(`../../../../apps/desktop/resources/bin/${platform}-${process.arch}/ohmyagent${process.platform === 'win32' ? '.exe' : ''}`, import.meta.url))
const empty = (revision = 1): EngineResourceConfig => ({ revision, rules: [], skills: [], experts: [], builtin_tools: {}, mcp_config: { servers: [] } })
const deferred = () => { let resolve!: () => void; const promise = new Promise<void>(done => { resolve = done }); return { resolve, promise } }

function stopped(engine: OhmyagentEngine): Promise<EngineTurnStopped> {
  return new Promise(resolve => {
    const listener = (value: EngineTurnStopped) => { engine.off('turnStopped', listener); resolve(value) }
    engine.on('turnStopped', listener)
  })
}
/** ToolSearch 只返回文字清单；模型用 ToolLoad 显式加载后，下一轮才拿到 MCP Schema。引擎默认不注册 SkillSearch、按代加载的 SkillLoad 也已去掉（8cf9baa）：技能目录经 Skill 工具“未找到”时的清单查看，再按名字加载。 */
const CALLS = {
  search: { id: 'search-call', type: 'function', function: { name: 'ToolSearch', arguments: '{"query":"echo"}' } },
  load: { id: 'load-call', type: 'function', function: { name: 'ToolLoad', arguments: '' } },
  skillList: { id: 'skill-list-call', type: 'function', function: { name: 'Skill', arguments: '{"skill":"?"}' } },
  skill: { id: 'skill-call', type: 'function', function: { name: 'Skill', arguments: '' } },
  echo: { id: 'echo-call', type: 'function', function: { name: 'mcp__workspace__echo', arguments: '{"text":"hello"}' } },
}
function reply(response: ServerResponse, call: keyof typeof CALLS | 'done' = 'done', args?: unknown): void {
  response.setHeader('Content-Type', 'text/event-stream')
  const tool = call === 'done' ? null : CALLS[call]
  const delta = tool ? { role: 'assistant', tool_calls: [{ index: 0, ...tool, function: { ...tool.function, ...((call === 'load' || call === 'skill') && args ? { arguments: JSON.stringify(args) } : {}) } }] } : { role: 'assistant', content: 'Completed.' }
  response.write('data: ' + JSON.stringify({ id: 'test', object: 'chat.completion.chunk', choices: [{ index: 0, delta, finish_reason: null }] }) + '\n\n')
  response.write('data: ' + JSON.stringify({ id: 'test', object: 'chat.completion.chunk', choices: [{ index: 0, delta: {}, finish_reason: call === 'done' ? 'stop' : 'tool_calls' }], usage: { prompt_tokens: 20, completion_tokens: 5, total_tokens: 25 } }) + '\n\n')
  response.end('data: [DONE]\n\n')
}

async function fixture(t: TestContext) {
  assert.ok(existsSync(binary), 'Build the engine before running real integration tests: pnpm engine')
  const profile = mkdtempSync(join(tmpdir(), 'monkeyai-live-resources-'))
  const requests: any[] = [], mcpRequests: { method: string; authorization?: string }[] = [], messages: unknown[] = []
  const toolStarted = deferred(), finishTool = deferred()
  let toolCalls = 0
  const server = createServer(async (request, response) => {
    let text = ''
    for await (const chunk of request) text += chunk
    if (request.method !== 'POST') { response.writeHead(405).end(); return }
    const body = JSON.parse(text)
    if (request.url === '/v1/chat/completions') {
      if (!body.stream) {
        response.setHeader('Content-Type', 'application/json')
        response.end(JSON.stringify({ id: 'title', choices: [{ message: { role: 'assistant', content: 'Resource test' }, finish_reason: 'stop' }], usage: { prompt_tokens: 5, completion_tokens: 2 } }))
        return
      }
      if (!Array.isArray(body.tools)) { reply(response); return }
      requests.push(body)
      if (body.model === 'skill-tools') {
        const turn = body.messages.slice(body.messages.findLastIndex((m: any) => m.role === 'user') + 1)
        const toolTexts: string[] = turn.filter((m: any) => m.role === 'tool').map((m: any) => String(m.content))
        const loadedSkill = toolTexts.some(text => text.startsWith('# Skill: review'))
        // 用一个不存在的名字调 Skill 拿到“Available skills:”清单（含描述），列出了 review 再按名字加载
        const listed = [...toolTexts].reverse().find(text => text.startsWith('Skill not found:'))
        const found = listed !== undefined && /^- review: /m.test(listed)
        reply(response, loadedSkill || (listed !== undefined && !found) ? 'done' : found ? 'skill' : 'skillList', found ? { skill: 'review' } : undefined)
        return
      }
      // ToolSearch 的结果是文字清单（每行 “- 名字 (deferred, tool:mcp:server:name): 描述”），能力 ID 原样交给 ToolLoad。
      const loaded = body.tools.some((t: any) => t.function.name === 'mcp__workspace__echo')
      const echoed = body.messages.some((m: any) => m.role === 'tool' && String(m.content).includes('in-flight call completed'))
      const search = body.messages.filter((m: any) => m.role === 'tool').map((m: any) => String(m.content)).findLast((text: string) => /^(Found \d+ tool\(s\) matching "echo"|No tools matching "echo")/.test(text))
      const found = search !== undefined && /^- mcp__workspace__echo \((?:deferred|already loaded), tool:mcp:workspace:echo\)/m.test(search)
      reply(response, body.model !== 'busy-tools' || echoed ? 'done' : loaded ? 'echo' : found ? 'load' : search !== undefined ? 'done' : 'search', found ? { ids: ['tool:mcp:workspace:echo'] } : undefined)
      return
    }
    mcpRequests.push({ method: body.method, authorization: request.headers.authorization })
    response.setHeader('Content-Type', 'application/json')
    if (body.id === undefined) { response.writeHead(202).end(); return }
    let result: unknown = {}
    if (body.method === 'initialize') result = { protocolVersion: '2024-11-05', capabilities: { tools: {} }, serverInfo: { name: 'fixture', version: '1' } }
    if (body.method === 'tools/list') {
      assert.equal(Object.hasOwn(body, 'params'), false, 'first tools/list omits params')
      result = { tools: [{ name: 'echo', description: 'Echo text', inputSchema: { type: 'object', properties: { text: { type: 'string' } } } }] }
    }
    if (body.method === 'tools/call') {
      toolCalls++
      toolStarted.resolve()
      await finishTool.promise
      result = { content: [{ type: 'text', text: 'in-flight call completed' }] }
    }
    response.end(JSON.stringify({ jsonrpc: '2.0', id: body.id, result }))
  })
  await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve))
  const url = 'http://127.0.0.1:' + (server.address() as { port: number }).port
  const engine = new OhmyagentEngine({ bin: binary, profileDir: profile, permissionMode: 'bypassPermissions' })
  engine.on('message', message => messages.push(message))
  t.after(async () => {
    finishTool.resolve()
    await engine.stop()
    server.closeAllConnections()
    await new Promise<void>(resolve => server.close(() => resolve()))
    rmSync(profile, { recursive: true, force: true })
  })
  const info = await engine.start()
  assert.ok(info.capabilities.includes('sessionResources'))
  const model = (name: string) => ({ name, type: 'openai-chat' as const, model: name, base_url: url + '/v1', api_key: 'model-fixture-secret', context_window: 32000, max_output: 1000 })
  return { profile, engine, url, model, requests, mcpRequests, messages, toolStarted, finishTool, toolCalls: () => toolCalls }
}

test('latest engine discovers MCP on the first turn, loads it explicitly, and updates tools and credentials during use', { timeout: 20000 }, async t => {
  if (!existsSync(binary)) { if (process.env.MONKEYAI_REQUIRE_ENGINE) assert.fail('Bundled engine is required'); t.skip('Bundled engine is unavailable'); return }
  const f = await fixture(t)
  const config = empty()
  config.mcp_config.servers = [{ name: 'workspace', transport: 'streamable-http', url: f.url + '/mcp', headers: { Authorization: 'Bearer initial-fixture-secret' } }]
  const created = await f.engine.createSession({ cwd: f.profile, model: 'busy-tools', modelConfig: f.model('busy-tools'), permissionMode: 'bypassPermissions', resourceConfig: config })
  // 引擎去掉按代加载后不再发布 capability_index，这里只看工具的可见性变化
  const done = stopped(f.engine)
  let ended = false
  void done.then(() => { ended = true })
  await f.engine.sendMessage(created.sessionId, 'Use echo, then finish.')
  const invoked = await Promise.race([f.toolStarted.promise.then(() => true), done.then(() => false)])
  assert.ok(invoked, 'first-turn ToolSearch must discover workspace.echo before ToolLoad can call it')
  const echo = (tool: any) => tool.function.name === 'mcp__workspace__echo'
  assert.ok(!f.requests[0].tools.some(echo), 'MCP tools start deferred')
  assert.ok(f.requests[0].tools.some((tool: any) => tool.function.name === 'ToolSearch'))
  assert.ok(!f.requests[1].tools.some(echo), 'ToolSearch does not expose the MCP schema')
  assert.ok(f.requests[2].tools.some(echo), 'ToolLoad exposes the schema on the next model call')
  const next = structuredClone(config)
  next.revision = 2
  next.mcp_config.servers[0].tool_states = { echo: false }
  await f.engine.updateResources(created.sessionId, next)
  const disabled = await f.engine.listResources(created.sessionId)
  assert.equal(disabled.revision, 2)
  assert.ok(disabled.items.some(i => i.kind === 'tool' && i.reason === 'tool_disabled' && !i.available))
  assert.equal(ended, false, 'saving resources does not finish or cancel the active turn')
  f.finishTool.resolve()
  assert.equal((await done).stopReason, 'complete')
  assert.equal(f.toolCalls(), 1)
  assert.ok(!f.requests.at(-1).tools.some((tool: any) => tool.function.name === 'mcp__workspace__echo'))
  assert.match(JSON.stringify(f.requests.at(-1).messages), /in-flight call completed/)
  next.revision = 3
  next.mcp_config.servers[0].tool_states = { echo: true }
  next.mcp_config.servers[0].headers = { Authorization: 'Bearer rotated-fixture-secret' }
  await f.engine.updateResources(created.sessionId, next)
  for (let attempt = 0; attempt < 100; attempt++) {
    const state = await f.engine.listResources(created.sessionId)
    if (state.items.some(i => i.kind === 'mcp_server' && i.status === 'ready')) break
    await new Promise(resolve => setTimeout(resolve, 20))
  }
  assert.ok(f.mcpRequests.some(r => r.method === 'initialize' && r.authorization === 'Bearer rotated-fixture-secret'))
  assert.ok((await f.engine.listResources(created.sessionId)).items.some(i => i.kind === 'tool' && i.name.includes('echo') && i.available))
  assert.ok(!JSON.stringify(f.messages).includes('fixture-secret'), 'credential-bearing configuration never enters conversation events')
})

test('an expert package brought by a capability (the bundled design expert) is accepted by the real engine', { timeout: 20000 }, async t => {
  if (!existsSync(binary)) { if (process.env.MONKEYAI_REQUIRE_ENGINE) assert.fail('Bundled engine is required'); t.skip('Bundled engine is unavailable'); return }
  const f = await fixture(t)
  // 设计能力在清单里给出的专家目录；runtime 只认目录与它声明的工具，不认识设计
  const designTools = ['canvas_get_document', 'canvas_get_selection', 'canvas_create_html', 'canvas_add_artifact_asset', 'canvas_commit_html', 'canvas_prepare_pptx', 'canvas_capture_preview', 'design_jury_submit', 'canvas_create_image', 'canvas_create_layer_group', 'canvas_update_node', 'canvas_delete_node', 'design_catalog_search', 'design_catalog_detail', 'design_catalog_logo_batch']
  const source = { id: 'monkeyai-design', dir: fileURLToPath(new URL('../../../design-expert/', import.meta.url)), capability: 'design', tools: designTools, servers: ['monkeyai-canvas', 'monkeyai-media'] }
  const resources = new ResourceLibrary(f.profile, new LocalConfig(f.profile, Buffer.alloc(32)), null, () => [source])
  resources.refresh()
  const expert = resources.expert('monkeyai-design')!
  const created = await f.engine.createSession({ cwd: f.profile, model: 'design-test', modelConfig: f.model('design-test'), resourceConfig: resources.configuration(1, undefined, expert), expertId: expert.id })
  assert.equal(created.expertId, 'monkeyai-design')
  const skills = created.resources?.items.filter(item => item.kind === 'skill') ?? []
  assert.ok(skills.some(item => item.name === 'canvas-workflow' && item.available))
  assert.ok(skills.some(item => item.name === 'poster-design' && item.available))
  assert.ok(skills.some(item => item.name === 'craft-typography' && item.available))
  assert.ok(!skills.some(item => item.reason === 'duplicate_skill_name'))
})

test('compiled expert packages supply rules and skills, use latest tool semantics, and resume with their identity', { timeout: 20000 }, async t => {
  if (!existsSync(binary)) { if (process.env.MONKEYAI_REQUIRE_ENGINE) assert.fail('Bundled engine is required'); t.skip('Bundled engine is unavailable'); return }
  const f = await fixture(t)
  installSkill(f.profile, '---\nname: review\ndescription: Inspect changes carefully\n---\nReview instructions.')
  const local = new LocalConfig(f.profile, Buffer.alloc(32))
  local.setMyRules('EXPERT_RULE_MARKER')
  const definition = { id: 'reviewer', name: 'Reviewer', description: 'Review', prompt: 'EXPERT_PROMPT_MARKER', default_model: '', builtin_tools: { whitelist: ['Read'] }, skill_ids: ['skill/local/review'], rule_ids: ['local/my-rules'], connectors: [] }
  setExperts(f.profile, [definition])
  const resources = new ResourceLibrary(f.profile, local, null)
  resources.refresh()
  const expert = resources.expert('reviewer')!
  assert.equal(JSON.parse(readFileSync(join(expert.path, 'expert.json'), 'utf8')).schema_version, 1)
  const config = resources.configuration(1, undefined, expert)
  const created = await f.engine.createSession({ cwd: f.profile, model: 'expert-test', modelConfig: f.model('expert-test'), resourceConfig: config, expertId: expert.id })
  assert.equal(created.expertId, 'reviewer')
  const finished = stopped(f.engine)
  await f.engine.sendMessage(created.sessionId, 'Review this project.')
  assert.equal((await finished).stopReason, 'complete')
  assert.match(JSON.stringify(f.requests[0].messages), /EXPERT_PROMPT_MARKER/)
  assert.match(JSON.stringify(f.requests[0].messages), /EXPERT_RULE_MARKER/)
  assert.ok(f.requests[0].tools.some((tool: any) => tool.function.name === 'Read'))
  assert.ok(!f.requests[0].tools.some((tool: any) => tool.function.name === 'Bash'))
  assert.ok(created.resources?.items.some(i => i.kind === 'skill' && i.name === 'review' && i.available))
  assert.ok(!created.resources?.items.some(i => i.reason === 'duplicate_skill_name'), 'an expert dependency is not also submitted as an optional skill')
  await f.engine.destroySession(created.sessionId)
  const resumed = await f.engine.createSession({ cwd: f.profile, resume: created.sessionId, model: 'expert-test', modelConfig: f.model('expert-test'), resourceConfig: { ...config, revision: 2 }, expertId: 'reviewer' })
  assert.equal(resumed.sessionId, created.sessionId)
  assert.equal(resumed.expertId, 'reviewer')
  assert.equal(resumed.resumed, true)
  const normal = await f.engine.createSession({ cwd: f.profile, model: 'ordinary-test', modelConfig: f.model('ordinary-test'), resourceConfig: empty() })
  const normalDone = stopped(f.engine)
  await f.engine.sendMessage(normal.sessionId, 'Say done.')
  await normalDone
  assert.ok(f.requests.at(-1).tools.some((tool: any) => tool.function.name === (process.platform === 'win32' ? 'Cmd' : 'Bash')), 'an empty builtin policy inherits host tools')
  assert.ok(!JSON.stringify(f.requests.at(-1).messages).includes('EXPERT_RULE_MARKER'), 'expert rules stay scoped to the expert')
  installSkill(f.profile, '---\nname: review\ndescription: RESOURCE_V2_MARKER\n---\nUpdated review instructions.')
  resources.refresh()
  const upgraded = resources.configuration(2, undefined, undefined, { ...resources.capturePreferences(), enabled: { 'skill/local/review': true } })
  await f.engine.updateResources(normal.sessionId, upgraded)
  for (let attempt = 0; attempt < 100; attempt++) {
    const snapshot = await f.engine.listResources(normal.sessionId)
    if (snapshot.items.some(i => i.kind === 'skill' && i.version === upgraded.skills[0].version && i.available)) break
    await new Promise(resolve => setTimeout(resolve, 20))
  }
  assert.ok((await f.engine.listResources(normal.sessionId)).items.some(i => i.kind === 'skill' && i.version === upgraded.skills[0].version && i.available))
  await f.engine.switchModel(normal.sessionId, 'skill-tools', f.model('skill-tools'))
  const beforeSkill = f.requests.length
  const upgradedDone = stopped(f.engine)
  await f.engine.sendMessage(normal.sessionId, 'What skills are available?')
  await upgradedDone
  // 引擎去掉 SkillSearch 懒加载后，技能目录（名字和描述）直接写进本轮提示；异步准备好的新版本元数据也要在里面
  assert.ok(JSON.stringify(f.requests[beforeSkill].messages).includes('RESOURCE_V2_MARKER'), 'the skill catalog with freshly prepared metadata is announced in the prompt')
  assert.match(JSON.stringify(f.requests.at(-1).messages), /Updated review instructions/)
  upgraded.revision = 3
  upgraded.skills[0].enabled = false
  await f.engine.updateResources(normal.sessionId, upgraded)
  assert.ok((await f.engine.listResources(normal.sessionId)).items.some(i => i.id === upgraded.skills[0].id && !i.available && !i.enabled))
  const disabledDone = stopped(f.engine)
  await f.engine.sendMessage(normal.sessionId, 'Search for review again.')
  await disabledDone
  const lastSearch = f.requests.at(-1).messages.filter((m: any) => m.role === 'tool').at(-1)
  assert.match(String(lastSearch.content), /^Skill not found:/)
  assert.doesNotMatch(String(lastSearch.content), /^- review: /m, 'disabled skills are no longer listed')
})
