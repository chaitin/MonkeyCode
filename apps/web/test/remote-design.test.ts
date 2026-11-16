/**
 * [INPUT]: 依赖真实会话 store、设计服务、宿主目标和可控 ACP 边界。
 * [OUTPUT]: 验证未协商的远程设计拒绝写入、历史可读和设计状态防回退。
 * [POS]: 远程设计准入与状态回归；普通任务的媒体执行配置仍归执行端。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { methods } from '@agentclientprotocol/sdk'
import type { SessionHistoryPage } from '@monkeyai/protocol'
import { createSourceLoader } from './helpers/load-source.ts'

test('remote design creation and tool calls fail before any mutation, while local tools retain their behavior', async () => {
  let remote = true, connections = 0
  const calls: unknown[][] = []
  const loader = createSourceLoader({
    '@/services/host': { host: {}, windowTarget: () => remote ? { transport: 'relay' } : null },
    '@/services/acp': { methods, setHandlers() {}, disconnect() {}, connect: async () => { connections++; throw new Error('unexpected connection') } },
    '@/services/capabilities': { callCapability: async (...args: unknown[]) => { calls.push(args); return { ok: true } }, onCapabilityNotification: () => () => {} },
  })
  const { useSessions } = loader.load(loader.source('features/sessions/store.ts')) as typeof import('../src/features/sessions/store')
  const { designCall } = loader.load(loader.source('services/design/index.ts')) as typeof import('../src/services/design')
  await assert.rejects(useSessions.getState().create('/workspace', 'Design task', { design: { templateRef: null, designSystemRef: null, mediaModelId: null } }), /remote_host_unsupported/)
  await assert.rejects(designCall('canvas_update_node', { sessionId: 's' }), /remote_host_unsupported/)
  await assert.rejects(useSessions.getState().create('/workspace', 'Design expert', { profile: 'monkeyai-design' }), /remote_host_unsupported/)
  await assert.rejects(useSessions.getState().setExpert('s', 'monkeyai-design'), /remote_host_unsupported/)
  assert.equal(connections, 0)
  assert.deepEqual(calls, [])
  assert.equal(useSessions.getState().sessions.length, 0)
  remote = false
  assert.deepEqual(await designCall('canvas_update_node', { sessionId: 's' }), { ok: true })
  assert.equal(calls.length, 1)
})

test('opening a remote design session preserves its identity and history without reading design state', async t => {
  const design = { canvasId: 'canvas', localDesignPath: '.monkeyai/design/canvas', templateRef: null }
  const page: SessionHistoryPage = {
    session: { id: 's', cwd: '/work', status: 'idle', mode: 'auto', createdAt: '', updatedAt: '', capabilities: { design } },
    messages: [{ id: 'message', role: 'assistant', parts: [{ type: 'text', text: 'Existing design history' }], at: 1 }],
    toolCalls: {}, olderCursor: null, newerCursor: null, eventSeq: 1,
  }
  const requests: string[] = [], designCalls: string[] = []
  const loader = createSourceLoader({
    '@/services/host': { host: {}, windowTarget: () => ({ transport: 'relay' }) },
    '@/services/acp': { methods, setHandlers() {}, disconnect() {}, connect: async () => ({ request: async (method: string) => { requests.push(method); return method === '_monkeyai/session/messages' ? page : {} } }) },
    '@/services/design': { remoteDesignAvailable: () => false, designCall: async (name: string) => { designCalls.push(name); throw new Error('unexpected design call') }, onDesignNotification: () => () => {} },
  })
  const { useSessions } = loader.load(loader.source('features/sessions/store.ts')) as typeof import('../src/features/sessions/store')
  t.after(() => useSessions.getState().reset())
  await useSessions.getState().open('s')
  const view = useSessions.getState().views.s
  assert.equal(view.id, 's')
  assert.equal(view.messages[0].parts[0].type, 'text')
  assert.equal(view.design?.canvasId, 'canvas')
  assert.equal(view.designPending, false)
  assert.ok(requests.includes('_monkeyai/session/messages'))
  assert.deepEqual(designCalls, [])
})

test('remote ordinary sends preserve the canvas without calling local design services; design execution remains read-only', async () => {
  let designCalls = 0
  const queued: any[] = []
  const loader = createSourceLoader({
    '@/services/host': { windowTarget: () => ({ transport: 'relay' }) },
    '@/services/design': { remoteDesignAvailable: () => false, designCall: async () => { designCalls++; return [] } },
    '@/services/acp/operations': { clientOperations: { acknowledgeCreation: async () => {} } },
    '@/services/acp/uploads': { queueAttachments: (files: unknown[]) => files },
  })
  const { createSessionSender } = loader.load(loader.source('features/sessions/submission.ts'))
  const { emptyView } = loader.load(loader.source('features/sessions/transcript.ts'))
  let view = { ...emptyView('s', '/work'), expertId: '', configurationRevision: 3, design: { canvasId: 'canvas', localDesignPath: '.monkeyai/design/canvas', templateRef: null } }
  const design = view.design
  const send = createSessionSender({
    epoch: () => 1, current: () => true, view: () => view,
    patch: (_id: string, change: (current: typeof view) => typeof view) => { view = change(view) },
    latest: async () => {}, queue: async (request: unknown) => { queued.push(request) },
  })
  await send('s', '继续普通任务')
  assert.equal(designCalls, 0)
  assert.equal(queued.length, 1)
  assert.equal(queued[0].text, '继续普通任务')
  assert.deepEqual(queued[0].attachments, [])
  assert.equal(view.design, design)
  view.expertId = 'monkeyai-design'
  await assert.rejects(send('s', '不能继续设计'), /remote_host_unsupported/)
  assert.equal(queued.length, 1, '只读设计不入队也不改变任务')
  assert.equal(view.sending, false)
})

test('late design state responses cannot replace newer selections from another client', async t => {
  let finish!: (value: unknown) => void
  const calls: any[] = []
  const loader = createSourceLoader({
    '@/services/host': { host: {}, windowTarget: () => ({ transport: 'relay' }) },
    '@/services/acp': { methods, setHandlers() {}, disconnect() {} },
    '@/services/design': { remoteDesignAvailable: () => true, designCall: async (_tool: string, args: unknown) => { calls.push(args); return new Promise(resolve => { finish = resolve }) }, onDesignNotification: () => () => {} },
  })
  const { useSessions } = loader.load(loader.source('features/sessions/store.ts')) as typeof import('../src/features/sessions/store')
  const { emptyView } = loader.load(loader.source('features/sessions/transcript.ts'))
  const design = { revision: 2, canvasId: 'canvas', localDesignPath: '.monkeyai/design/canvas', templateRef: null }
  useSessions.setState({ views: { s: { ...emptyView('s', '/work'), design } } })
  t.after(() => useSessions.getState().reset())
  const pending = useSessions.getState().designStyleDecision('s', 'skipped')
  assert.equal(calls[0].expectedStateRevision, 2)
  const newest = { ...design, revision: 4, styleDecision: 'selected', styleRef: { id: 'new-style' } }
  useSessions.getState().applyDesign('s', newest as any)
  finish({ ...design, revision: 3, styleDecision: 'skipped' })
  await pending
  useSessions.getState().applyDesign('s', { ...design, revision: 1 } as any)
  assert.equal(useSessions.getState().views.s.design?.revision, 4)
  assert.equal(useSessions.getState().views.s.design?.styleRef?.id, 'new-style')
})
