/**
 * [INPUT]: 依赖真实引擎夹具、模型剧本与 MCP 服务替身。
 * [OUTPUT]: 验证延迟工具加载、可信调用标识及凭据不落盘。
 * [POS]: 能力工具的端到端契约；正常停机并释放文件锁后扫描完整 profile。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { GATEWAY_KEY } from '../src/control-plane.ts'
import { startMcpServer } from '../src/mcp-server.ts'
import { assertNotPersisted, lastToolResult, liveRuntime, newSession, prompt, registerCapability, requireEngine, toolNames } from './harness.ts'

// 能力的 MCP 工具在真引擎里的可见性：清单里的入口工具预加载，其余的先是"延迟"的，模型经 ToolSearch 找到能力 id、ToolLoad 激活后下一轮才拿到 Schema；
// 调用打到能力的服务时带着登记的请求头与会话头，工具调用 id 由引擎定，不是模型说了算。

const SERVER = 'workspace'
const SECRET = 'capability-fixture-secret'

test('the real engine preloads a capability entry point, activates deferred tools through ToolSearch and ToolLoad and calls them with trusted ids', { timeout: 120_000 }, async (t) => {
  if (!requireEngine(t)) return
  const mcp = await startMcpServer(['gateway', 'review'])
  t.after(() => mcp.close())
  const live = await liveRuntime(t, {
    turn: (body, step) => {
      const names = toolNames(body)
      if (step === 1) {
        assert.ok(names.includes('ToolSearch') && names.includes('ToolLoad'), 'deferred tools are reached through search and load')
        assert.ok(names.includes(`mcp__${SERVER}__gateway`), 'the preloaded entry point is available at once')
        assert.ok(!names.includes(`mcp__${SERVER}__review`), 'other tools of the server stay deferred')
        return [{ name: 'ToolSearch', arguments: { query: 'review' } }]
      }
      if (step === 2) {
        assert.match(lastToolResult(body), new RegExp(`mcp__${SERVER}__review \\(deferred, tool:mcp:${SERVER}:review\\)`), 'search lists the deferred tool with its capability id')
        assert.ok(!names.includes(`mcp__${SERVER}__review`), 'search does not load schemas')
        return [{ name: 'ToolLoad', arguments: { ids: [`tool:mcp:${SERVER}:review`] } }]
      }
      if (step === 3) {
        assert.match(lastToolResult(body), new RegExp(`Loaded for the next model call: mcp__${SERVER}__review`))
        assert.ok(names.includes(`mcp__${SERVER}__review`), 'loading activates the schema for the next call')
        return [{ name: `mcp__${SERVER}__review`, arguments: { text: 'ENGINE_TOOL_ARG' }, id: 'model-chosen-id' }]
      }
      assert.match(JSON.stringify(body.messages), /ENGINE_TOOL_ARG/, 'the tool result comes back to the model')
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
  assert.equal(live.model.requests.length, 4)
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
