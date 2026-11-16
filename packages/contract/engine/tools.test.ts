/**
 * [INPUT]: 依赖真实引擎夹具、模型剧本与 MCP 服务替身。
 * [OUTPUT]: 验证默认代码模式下工具搜索与真实 MCP 调用、搜索事件及父调用归属、连接器来源目录、固定顶层声明、可信调用标识及凭据不落盘。
 * [POS]: 能力工具的端到端契约；正常停机并释放文件锁后扫描完整 profile。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { GATEWAY_KEY } from '../src/control-plane.ts'
import { startMcpServer } from '../src/mcp-server.ts'
import { assertNotPersisted, codeCall, codeCatalog, codeSearch, lastCodeResult, liveRuntime, newSession, prompt, registerCapability, requireEngine, toolNames } from './harness.ts'

// 能力的 MCP 工具由代码里的真实 ToolSearch 发现完整 Schema，再通过 tools 调用；顶层声明始终只有 ExecuteCode。
// 调用打到能力服务时携带登记的请求头与会话归属，真实内层调用 id 由引擎生成，不沿用模型的外层 id。

const SERVER = 'workspace'
const SECRET = 'capability-fixture-secret'

test('the default code mode searches capability schemas and calls real tools with trusted ids without changing native declarations', { timeout: 120_000 }, async (t) => {
  if (!requireEngine(t)) return
  const mcp = await startMcpServer(['gateway', 'review'])
  t.after(() => mcp.close())
  const live = await liveRuntime(t, {
    turn: (body, step) => {
      assert.deepEqual(toolNames(body), ['ExecuteCode'], 'discovery never changes the native tool list')
      if (step === 1) {
        assert.ok(codeCatalog(body).includes(`mcp__${SERVER}__gateway`), 'the preloaded entry point is listed in the code catalog')
        return [codeSearch('review')]
      }
      const result = lastCodeResult(body)
      assert.equal(result.error, undefined, JSON.stringify(result))
      if (step === 2) {
        assert.ok(result.tool_calls.some(call => call.name === 'ToolSearch' && call.status === 'completed'), 'search uses a real tool call')
        const schemas = JSON.parse(result.output) as { name: string; input_schema: { type?: string } }[]
        const review = schemas.find(tool => tool.name === `mcp__${SERVER}__review`)
        assert.ok(review, 'search finds the deferred review tool')
        assert.deepEqual(review.input_schema, { type: 'object' }, 'search returns the actual MCP input schema as data')
        return [codeCall({ name: review.name, arguments: { text: 'ENGINE_TOOL_ARG' }, id: 'model-chosen-id' })]
      }
      assert.match(result.output, /ENGINE_TOOL_ARG/, 'the real tool result comes back through the program')
      assert.ok(result.tool_calls.some(call => call.name === `mcp__${SERVER}__review` && call.status === 'completed'))
      return 'Done.'
    },
  })
  await registerCapability(live.rt, {
    schema_version: 1,
    kind: 'capability',
    id: 'engine-test',
    version: '1.0.0',
    lifecycle: true,
    provides: { mcp: [{ name: SERVER, url: mcp.base + '/mcp/workspace', headers: { Authorization: `Bearer ${SECRET}` }, agent: true, tools: ['gateway', 'review'] }] },
    session: { auto: true, profiles: { default: { preload_tools: [`mcp__${SERVER}__gateway`] } } },
  })
  const { sessionId } = await newSession(live.page, live.rt)
  assert.ok(mcp.requests.some((request) => request.method === 'initialize'), 'preloading connects the server when the session is created')
  assert.ok(!mcp.requests.some((request) => request.method === 'tools/call'), 'preloading never executes tools')

  const result = await prompt(live.page, sessionId, 'Find the review tool and use it, then finish.')
  assert.deepEqual(live.model.errors, [])
  assert.equal(result.stopReason, 'end_turn')
  assert.equal(live.model.requests.length, 3)
  const updates = live.page.notifications('session/update').map(params => params.update as {
    sessionUpdate: string; name?: string; _meta?: { parentToolCallId?: string }
  })
  assert.ok(updates.some(update => update.sessionUpdate === 'tool_call' && update.name === 'ToolSearch' && update._meta?.parentToolCallId), 'the real search reaches the client with its parent program')
  const calls = mcp.requests.filter((request) => request.method === 'tools/call')
  assert.equal(calls.length, 1)
  const call = calls[0]!
  const params = call.params as { name: string; arguments: Record<string, unknown>; _meta?: Record<string, unknown> }
  assert.equal(params.name, 'review')
  assert.deepEqual(params.arguments, { text: 'ENGINE_TOOL_ARG' })
  assert.equal(call.headers.authorization, `Bearer ${SECRET}`, 'the registered header reaches the capability')
  // 会话头只给页面点名的能力（会话 id 预先生成）；自动装入的能力靠引擎在 _meta 里带的会话 id
  assert.equal(call.headers['x-monkeyai-session-id'], undefined)
  assert.equal(typeof params._meta?.tool_call_id, 'string')
  assert.notEqual(params._meta?.tool_call_id, 'model-chosen-id', 'the model does not choose the operation identity')
  assert.equal(params._meta?.session_id, sessionId)

  // 停机完成后再扫描：Windows 禁止读取引擎仍独占锁住的 session.lock；stop 保留目录供落盘断言使用。
  assert.equal(await live.rt.stop(), 0, live.rt.logs())
  // 凭据不进会话记录：包含停机刷盘后的全部文件；能力请求头无明文，网关密钥只以密文保存。
  assertNotPersisted(live.rt.profileDir, SECRET)
  assertNotPersisted(live.rt.profileDir, GATEWAY_KEY)
})

test('the default code mode discovers opaque connector tools by business metadata', { timeout: 120_000 }, async (t) => {
  if (!requireEngine(t)) return
  const mcp = await startMcpServer(['lookup'])
  t.after(() => mcp.close())
  const connectorId = '11111111-1111-4111-8111-111111111111'
  const live = await liveRuntime(t, {
    resources: { connectors: [{
      id: connectorId, name: '致用', description: 'CRM 客户和商机管理', ownership_type: 'system',
      authorization_mode: 'none', authorization_status: 'not_required', capabilities: ['catalog', 'invoke'],
      mcp_gateway: { url: mcp.base + '/mcp/crm', transport: 'streamable_http', authentication: 'api_key', required_scope: 'mcp:invoke' },
      tools: [{ name: 'lookup', enabled: true }], tools_version: '1',
    }] },
    turn: (body, step) => {
      if (step === 1) {
        assert.deepEqual(toolNames(body), ['ExecuteCode'])
        const catalog = codeCatalog(body)
        assert.ok(catalog.includes('mcp__c'), 'the initial code catalog lists the connector tools')
        // 新版目录只列工具名与简述；业务名称和用途通过真实 ToolSearch 的检索结果验证，不依赖目录说明文案。
        assert.ok(!catalog.includes(mcp.base) && !catalog.includes(GATEWAY_KEY), 'discovery context contains no connection credentials')
        return [codeSearch('致用 CRM')]
      }
      assert.deepEqual(toolNames(body), ['ExecuteCode'])
      const result = lastCodeResult(body)
      assert.equal(result.error, undefined, JSON.stringify(result))
      if (step === 2) {
        assert.ok(result.tool_calls.some(call => call.name === 'ToolSearch' && call.status === 'completed'), 'search uses a real tool call')
        const schemas = JSON.parse(result.output) as { name: string; input_schema: unknown }[]
        const lookup = schemas.find(tool => tool.name.endsWith('__lookup'))
        assert.ok(lookup, 'search returns the connector tool')
        assert.ok(lookup.name.startsWith('mcp__c'), 'source metadata discovers the runtime-derived tool name')
        assert.ok(lookup.input_schema, 'search provides the schema before the call')
        return [codeCall({ name: lookup.name, arguments: {} })]
      }
      assert.equal(step, 3)
      assert.ok(result.tool_calls.some(call => call.name.endsWith('__lookup') && call.status === 'completed'))
      return '已通过业务工具查到客户资料。'
    },
  })
  await live.page.call('_monkeyai/resources/preferences/set', { enabled: { ['mcp/server/' + connectorId]: true }, tool_states: {}, builtin_tools: {}, connector_bindings: {} })
  const { sessionId } = await newSession(live.page, live.rt)
  const result = await prompt(live.page, sessionId, '用致用查询客户资料。').catch(error => {
    assert.deepEqual(live.model.errors, [], String(error))
    throw error
  })
  assert.equal(result.stopReason, 'end_turn')
  assert.deepEqual(live.model.errors, [])
  assert.equal(live.model.requests.length, 3)
  const calls = mcp.requests.filter(request => request.method === 'tools/call')
  assert.equal(calls.length, 1)
  assert.equal((calls[0]!.params as { name: string }).name, 'lookup')
})
