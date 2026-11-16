/**
 * [INPUT]: 依赖真实 runtime、设计提供方、HTTP 写入与持久画布。
 * [OUTPUT]: 验证内部命令的小回执、画布落盘、过期版本拒绝和截图后的修订推进。
 * [POS]: runtime 能力代理到内部 MCP 的跨进程回归；持久去重另由 Go 用例覆盖。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
import test from 'node:test'
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { startDesign, selection } from './harness.ts'
import type { CanvasDocument } from '@monkeyai/protocol'

test('internal design commands return small receipts and reject stale canvas mutations', async t => {
  const f = await startDesign(t)
  const client = f.client('command-ui')
  await client.init()
  const sessionId = await client.newSession({ capabilities: { design: selection } })
  const initial = await f.ui<{ document: CanvasDocument }>('canvas_get', { sessionId })
  const params = { server: 'monkeyai-design', tool: 'canvas_apply', sessionId, expectedRevision: initial.document.revision ?? 0,
    arguments: { operation: { type: 'node.create', node: { id: 'group-command', type: 'group', x: 0, y: 0, width: 200, height: 100, zIndex: 1 } } }, _meta: { operationId: randomUUID() } }
  const invoke = async (value: { tool: string; arguments: Record<string, unknown>; expectedRevision?: number; expectedStateRevision?: number; _meta: { operationId: string } }) => {
    const response = await fetch(f.endpoint.httpBase + '/cap/monkeyai-design-write/mcp', { method: 'POST', headers: { Authorization: `Bearer ${f.endpoint.token}`, 'Content-Type': 'application/json', Accept: 'application/json, text/event-stream' }, body: JSON.stringify({ jsonrpc: '2.0', id: value._meta.operationId, method: 'tools/call', params: { name: value.tool, arguments: { sessionId, ...value.arguments }, _meta: { monkeyaiOperation: { operationId: value._meta.operationId, sessionId, expectedRevision: value.expectedRevision, expectedStateRevision: value.expectedStateRevision } } } }) })
    return { status: response.status, body: await response.json() as any }
  }
  const first = await invoke(params)
  assert.equal(first.status, 200, JSON.stringify(first.body))
  assert.equal(first.body.result.structuredContent.result.canvas, true)
  assert.equal(first.body.result.structuredContent.result.document, undefined)
  assert.ok(JSON.stringify(first.body).length < 2048)
  const after = await f.ui<{ document: CanvasDocument }>('canvas_get', { sessionId })
  assert.equal(after.document.revision, (initial.document.revision ?? 0) + 1)
  assert.equal(after.document.nodes.filter(node => node.id === 'group-command').length, 1)
  const conflict = await invoke({ ...params, _meta: { operationId: randomUUID() } })
  assert.equal(conflict.body.result.isError, true)
  assert.equal(conflict.body.result.structuredContent.result.reason, 'canvas_revision_conflict')
  const state = await f.ui<{ revision?: number }>('design_state', { sessionId })
  const stateConflict = await invoke({ tool: 'design_style_decision', arguments: { decision: 'skipped' }, expectedStateRevision: (state.revision ?? 0) + 1, _meta: { operationId: randomUUID() } })
  assert.equal(stateConflict.body.result.structuredContent.result.reason, 'design_state_revision_conflict')
  assert.deepEqual(await f.ui('design_state', { sessionId }), state)
  const slide = await f.design.canvas.createHtml(sessionId, { title: 'Slide', slideIndex: 1, draft: false, userInitiated: true, width: 320, height: 240, content: '<!doctype html><html><body>Slide</body></html>' })
  let revision = slide.document.revision
  // 连续截图必须通过回执推进修订，不依赖 SSE 通知恰好先到达。
  for (let i = 0; i < 2; i++) {
    const rendered = await invoke({ tool: 'canvas_render_slide', arguments: { nodeId: slide.node.id }, expectedRevision: revision, _meta: { operationId: randomUUID() } })
    const receipt = rendered.body.result.structuredContent?.result
    assert.equal(rendered.body.result.isError, undefined, JSON.stringify(rendered.body))
    assert.equal(receipt.canvas, true)
    assert.equal(receipt.revision, (revision ?? 0) + 1)
    assert.equal(receipt.value.document, undefined)
    assert.match(receipt.value.path, /\/previews\//)
    revision = receipt.revision
  }
})
