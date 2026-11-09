/**
 * [INPUT]: 依赖真实设计调用链、画布 store、通知重连、ESM 图标目录与本机宿主目标替身。
 * [OUTPUT]: 验证重连补读、选区恢复和读取期间新状态不被覆盖。
 * [POS]: 本机设计会话恢复回归；使用实际设计服务和可控 MCP 提供方。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { act, createElement } from 'react'
import * as protocol from '@monkeyai/protocol'
import type { CanvasDocument, CanvasNode } from '@monkeyai/protocol'
import { createMarkdownDom } from './helpers/markdown-dom.ts'
import { createSourceLoader } from './helpers/load-source.ts'

// 通知流断开又接上之后的补读：断开期间 Agent 改了画布、设计能力重启丢了选区，接上后界面自己读回最新画布并把选区交回去。

const node = (id: string): CanvasNode => ({ id, type: 'image', source: `${id}.png`, x: 0, y: 0, width: 10, height: 10, zIndex: 0 })
const canvas = (ids: string[], updatedAt: number): CanvasDocument => ({ schemaVersion: 1, id: 'canvas-1', title: 'Canvas', nodes: ids.map(node), createdAt: 1, updatedAt })
const settle = async () => { for (let i = 0; i < 10; i++) await new Promise(resolve => setImmediate(resolve)) }

/** 设计能力替身：一份画布、一个选区；只有连着的客户端收得到通知（断开期间的改动推不过来） */
function designCapability() {
  let document = canvas(['a'], 1)
  let selection: { nodeIds: string[]; focusedNodeId?: string } = { nodeIds: [] }
  const live = new Set<FakeClient>()
  const calls: string[] = []
  class FakeClient {
    fallbackNotificationHandler?: (notification: { method: string; params?: Record<string, unknown> }) => Promise<void>
    onerror?: () => void
    async connect() { live.add(this) }
    async close() { live.delete(this) }
    async callTool(request: { name: string; arguments: Record<string, unknown> }) {
      calls.push(request.name)
      if (request.name === 'canvas_get') return { structuredContent: { result: { document } } }
      if (request.name === 'canvas_select') {
        const args = request.arguments as { nodeIds: string[]; focusedNodeId?: string }
        selection = { nodeIds: args.nodeIds, ...(args.focusedNodeId ? { focusedNodeId: args.focusedNodeId } : {}) }
        return { structuredContent: { result: { selection } } }
      }
      throw new Error('unexpected tool ' + request.name)
    }
  }
  return {
    Client: FakeClient,
    calls,
    get selection() { return selection },
    /** Agent 经引擎工具改了画布：推给此刻连着的界面 */
    agentAdds(id: string, updatedAt: number) {
      const created = node(id)
      document = { ...document, nodes: [...document.nodes, created], updatedAt }
      for (const client of live) void client.fallbackNotificationHandler?.({ method: protocol.DESIGN_CANVAS_CHANGED, params: { sessionId: 's', canvasId: document.id, operation: { type: 'node.create', node: created }, document } })
    },
    /** 能力进程重启：内存里的选区没了 */
    restart() { selection = { nodeIds: [] } },
  }
}

test('after the notification stream comes back the page reads the canvas the agent changed meanwhile and hands the selection back', async (t) => {
  const dom = createMarkdownDom()
  const { createRoot } = await import('react-dom/client')
  const capability = designCapability()
  const connection = new Set<(connected: boolean) => void>()
  const reloads: string[] = []
  const loader = createSourceLoader({
    '@/features/browser-control/BrowserControl': { BrowserControlPanel: () => null },
    '@/features/workspace/WorkspacePanel': { WorkspacePanel: () => null },
    '@hugeicons/core-free-icons': await import('@hugeicons/core-free-icons'),
    '@modelcontextprotocol/sdk/client/index.js': { Client: capability.Client },
    '@modelcontextprotocol/sdk/client/streamableHttp.js': { StreamableHTTPClientTransport: class {} },
    '@monkeyai/protocol': protocol,
    '@/services/acp': { onConnection: (listener: (connected: boolean) => void) => { connection.add(listener); return () => connection.delete(listener) } },
    '@/services/host': { windowTarget: () => null, host: { getRuntimeEndpoint: async () => ({ httpBase: 'http://127.0.0.1:52011', token: 'token' }), browser: {} } },
    '@/features/sessions/store': { useSessions: { getState: () => ({ applyDesign() {}, reloadDesign: (id: string) => reloads.push(id) }) } },
    '@/features/workspace/BrowserPane': { BrowserPane: () => null },
    './DesignBrowserSurface': { DesignBrowserSurface: () => null },
  })
  const { SessionTools } = loader.load(loader.source('pages/SessionTools.tsx'))
  const { useDesignCanvas } = loader.load(loader.source('entities/design-canvas/store.ts'))
  useDesignCanvas.getState().reset()
  const container = document.createElement('div')
  document.body.append(container)
  const root = createRoot(container)
  t.after(async () => {
    await act(async () => root.unmount())
    dom.close()
  })
  const connected = async (value: boolean) => { for (const listener of connection) listener(value); await settle() }
  const nodes = () => useDesignCanvas.getState().documents.s?.nodes.map((item: CanvasNode) => item.id)

  await act(async () => root.render(createElement(SessionTools, { design: true, sessionId: 's', scope: { accountId: 'a', sessionId: 's' }, navigation: null, panels: ['canvas'], onOpenPanel() {}, onClosePanel() {}, onReorder() {}, children: createElement('div', null, 'canvas') })))
  await settle()
  await useDesignCanvas.getState().load('s')
  useDesignCanvas.getState().select('s', ['a'], 'a')
  await settle()
  assert.deepEqual(capability.selection, { nodeIds: ['a'], focusedNodeId: 'a' })
  capability.agentAdds('b', 2)
  await settle()
  assert.deepEqual(nodes(), ['a', 'b'], 'live changes arrive as notifications')
  const reloadsBefore = reloads.length

  // 运行时重启：通知流断了；这期间 Agent 又改了画布（推不过来），设计能力也重启过（选区丢了）
  await connected(false)
  capability.agentAdds('c', 3)
  capability.restart()
  await settle()
  assert.deepEqual(nodes(), ['a', 'b'], 'the change made while disconnected never arrived')

  await connected(true)
  assert.deepEqual(nodes(), ['a', 'b', 'c'], 'the page reads the canvas back once the stream is up again')
  assert.deepEqual(capability.selection, { nodeIds: ['a'], focusedNodeId: 'a' }, 'the selection the page shows is handed back to the restarted capability')
  assert.deepEqual(reloads.slice(reloadsBefore), ['s'], 'the design state is read again too')

  // 接上之后照常收通知
  capability.agentAdds('d', 4)
  await settle()
  assert.deepEqual(nodes(), ['a', 'b', 'c', 'd'])
})

/** 画布 store 单独测：designCall 由测试控制 */
function canvasStore(designCall: (tool: string, args: any) => Promise<any>) {
  const loader = createSourceLoader({
    '@/services/design': { designCall, DESIGN_MEDIA_TIMEOUT_MS: 600_000 },
  })
  const { useDesignCanvas } = loader.load(loader.source('entities/design-canvas/store.ts'))
  useDesignCanvas.getState().reset()
  return useDesignCanvas
}

test('manual size preferences update optimistically and undo or redo do not overwrite later preferences', async () => {
  let persisted = canvas(['a'], 1)
  let release!: () => void
  const held = new Promise<void>(resolve => { release = resolve })
  const operations: any[] = []
  const store = canvasStore(async (tool, args) => {
    if (tool !== 'canvas_apply') throw new Error('unexpected ' + tool)
    await held
    const operation = args.operation.type === 'node.batch' ? args.operation.operations[0] : args.operation
    operations.push(operation)
    persisted = { ...persisted, updatedAt: persisted.updatedAt + 1, nodes: persisted.nodes.map(item => ({ ...item, width: operation.width, height: operation.height })), ...(operation.userInitiated ? { containerLongEdges: { image: Math.max(operation.width, operation.height) } } : {}) }
    return { document: persisted }
  })
  store.getState().changed({ sessionId: 's', operation: { type: 'node.create', node: node('a') }, document: persisted })
  const pending = store.getState().apply('s', { type: 'node.batch', operations: [{ type: 'node.resize', nodeId: 'a', width: 720, height: 480, userInitiated: true }] })
  assert.deepEqual(store.getState().documents.s.containerLongEdges, { image: 720 }, '松手后立即可供新容器使用，不等待服务端回传')
  release()
  await pending
  assert.equal(operations[0].userInitiated, true)
  assert.equal(store.getState().past.s[0].redo.operations[0].userInitiated, undefined, '历史重放不再被视作一次手动缩放')
  persisted = { ...persisted, updatedAt: persisted.updatedAt + 1, containerLongEdges: { image: 960 } }
  store.getState().changed({ sessionId: 's', operation: { type: 'node.resize', nodeId: 'a', width: 720, height: 480 }, document: persisted })
  await store.getState().undo('s')
  assert.deepEqual(store.getState().documents.s.containerLongEdges, { image: 960 })
  await store.getState().redo('s')
  assert.deepEqual(store.getState().documents.s.containerLongEdges, { image: 960 })
  assert.equal(operations.at(-1).userInitiated, undefined)
})

test('a resync does not replace a newer canvas that arrived while it was reading', async () => {
  let release!: () => void
  const held = new Promise<void>(resolve => { release = resolve })
  const selections: unknown[] = []
  const store = canvasStore(async (tool, args) => {
    if (tool === 'canvas_get') { await held; return { document: canvas(['a', 'b'], 2) } }
    if (tool === 'canvas_select') { selections.push(args.nodeIds); return {} }
    throw new Error('unexpected ' + tool)
  })
  store.getState().changed({ sessionId: 's', canvasId: 'canvas-1', operation: { type: 'node.create', node: node('a') }, document: canvas(['a'], 1) })
  const resync = store.getState().resync('s')
  // 读的同时推来了更新的画布
  store.getState().changed({ sessionId: 's', canvasId: 'canvas-1', operation: { type: 'node.create', node: node('c') }, document: canvas(['a', 'b', 'c'], 3) })
  release()
  await resync
  assert.deepEqual(store.getState().documents.s.nodes.map((item: CanvasNode) => item.id), ['a', 'b', 'c'])
  assert.equal(selections.length, 1, 'the selection is handed back after the read')
})

test('a resync retries a canvas that failed to load and leaves unread canvases to the page', async () => {
  const calls: string[] = []
  let failing = true
  const store = canvasStore(async (tool) => {
    calls.push(tool)
    if (tool === 'canvas_get') {
      if (failing) throw new Error('capability_unavailable')
      return { document: canvas(['a'], 1) }
    }
    return {}
  })
  await store.getState().resync('never-opened')
  assert.deepEqual(calls, [], 'a canvas nobody asked for is not read')
  await store.getState().load('s')
  assert.equal(store.getState().errors.s, 'capability_unavailable')
  failing = false
  await store.getState().resync('s')
  assert.deepEqual(store.getState().documents.s.nodes.map((item: CanvasNode) => item.id), ['a'])
  assert.equal(store.getState().errors.s, undefined)
})

test('rapid canvas moves stay optimistic and commit in pointer-release order', async () => {
  let authoritative = canvas(['a'], 1)
  const releases: Array<() => void> = []
  const calls: unknown[] = []
  let store: ReturnType<typeof canvasStore>
  store = canvasStore(async (tool, args) => {
    if (tool === 'canvas_get') return { document: authoritative }
    assert.equal(tool, 'canvas_apply')
    calls.push(args.operation)
    await new Promise<void>(resolve => releases.push(resolve))
    const operations = args.operation.type === 'node.batch' ? args.operation.operations : [args.operation]
    const move = operations.find((operation: any) => operation.type === 'node.move')
    authoritative = {
      ...authoritative,
      nodes: authoritative.nodes.map(item => item.id === move.nodeId ? { ...item, x: move.x, y: move.y } : item),
      updatedAt: authoritative.updatedAt + 1,
    }
    store.getState().changed({ sessionId: 's', canvasId: authoritative.id, operation: args.operation, document: authoritative })
    return { document: authoritative }
  })
  store.getState().changed({ sessionId: 's', canvasId: authoritative.id, operation: { type: 'node.create', node: node('a') }, document: authoritative })

  const first = store.getState().apply('s', { type: 'node.batch', operations: [{ type: 'node.move', nodeId: 'a', x: 100, y: 20 }] })
  const second = store.getState().apply('s', { type: 'node.batch', operations: [{ type: 'node.move', nodeId: 'a', x: 200, y: 40 }] })
  assert.deepEqual([store.getState().documents.s.nodes[0]?.x, store.getState().documents.s.nodes[0]?.y], [200, 40], '松手位置立即留在画布上，不回跳旧坐标')
  await settle()
  assert.equal(calls.length, 1, '同一画布的写入按用户操作顺序提交')

  releases.shift()?.()
  await first
  assert.deepEqual([store.getState().documents.s.nodes[0]?.x, store.getState().documents.s.nodes[0]?.y], [200, 40], '前一次响应和通知不能覆盖后一次拖动预览')
  await settle()
  assert.equal(calls.length, 2)

  releases.shift()?.()
  await second
  assert.deepEqual([store.getState().documents.s.nodes[0]?.x, store.getState().documents.s.nodes[0]?.y], [200, 40])
  assert.deepEqual([authoritative.nodes[0]?.x, authoritative.nodes[0]?.y], [200, 40])
})
