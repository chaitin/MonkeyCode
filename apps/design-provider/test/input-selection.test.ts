/**
 * [INPUT]: 依赖真实 runtime、设计能力、持久画布和协议引擎替身。
 * [OUTPUT]: 验证普通媒体队列回合结束且能力重启后可继续发言，以及已消费插话和画布输入隔离。
 * [POS]: 消息输入生命周期的边界回归；无画布会话不承担画布契约，真实引用仍须校验，旧 runtime 保留兼容路径。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
import { test, type TestContext } from 'node:test'
import assert from 'node:assert/strict'
import { existsSync } from 'node:fs'
import { join } from 'node:path'
import type { CapabilitySessionRequest, CanvasMediaResponse, CanvasSelection, SessionHistoryPage } from '@monkeyai/protocol'
import { MONKEYAI_METHODS as M } from '@monkeyai/protocol/methods'
import { DesignCanvasService } from '../src/canvas/service.ts'
import { DesignSessions } from '../src/sessions.ts'
import { eventually, selection, startDesign, until } from './harness.ts'

test('ordinary media sessions send chat and queued image requests without a canvas, including after restart', async t => {
  const f = await startDesign(t)
  const client = f.client('ordinary-input')
  await client.init()
  const sessionId = await client.newSession({ capabilities: { design: { profile: 'media' } } })
  const sent = () => f.engineLog().filter(entry => entry.direction === 'in' && entry.message.method === 'session/sendMessage' && entry.message.params?.session_id === sessionId)

  assert.equal((await client.prompt(sessionId, '你好')).stopReason, 'end_turn')
  await client.agent.request(M.sessionQueue.name, { sessionId, action: 'add', id: 'ordinary-image', text: '帮我生成一只小狗图片', sendIfIdle: true })
  await until(() => sent().length === 2, 'ordinary image request reaches engine')
  assert.deepEqual(sent().map(entry => entry.message.params?.message), ['你好', '帮我生成一只小狗图片'])
  await eventually(async () => (await client.agent.request<SessionHistoryPage>(M.sessionMessages.name, { sessionId })).session.status === 'idle', 'ordinary image turn completes')

  const media = () => f.currentConfig(sessionId)?.mcp_config.servers.find(server => server.name === 'monkeyai-media')
  const previous = media()!.headers!.Authorization
  await f.restartDesign()
  await eventually(() => Boolean(media()?.headers?.Authorization && media()!.headers!.Authorization !== previous), 'ordinary session receives restarted media capability')
  await eventually(async () => (await client.agent.request<SessionHistoryPage>(M.sessionMessages.name, { sessionId })).session.status === 'idle', 'queued image turn completes')
  assert.equal((await client.prompt(sessionId, '重启后继续聊天')).stopReason, 'end_turn')
  assert.equal(sent().length, 3)
  const page = await client.agent.request<SessionHistoryPage>(M.sessionMessages.name, { sessionId })
  assert.equal(page.session.capabilities?.design?.canvasId, undefined)
  assert.equal(existsSync(join(f.workspace, '.monkeyai/design')), false, '普通输入不能靠创建画布绕过错误')
})

test('canvas input keeps the submitted selection across window changes and clears it on the next unbound input', async t => {
  const f = await startDesign(t)
  const client = f.client('canvas-input')
  await client.init()
  const sessionId = await client.newSession({ capabilities: { design: { ...selection, designType: 'video' } } })
  const first = (await f.ui<CanvasMediaResponse>('canvas_create_text', { sessionId, x: 0, y: 0 })).nodeIds[0]!
  const second = (await f.ui<CanvasMediaResponse>('canvas_create_text', { sessionId, x: 400, y: 0 })).nodeIds[0]!
  const sent = () => f.engineLog().filter(entry => entry.direction === 'in' && entry.message.method === 'session/sendMessage' && entry.message.params?.session_id === sessionId)
  const inputSelection = async () => (await f.design.canvas.getSelection(sessionId)).selection.nodeIds

  // ---- 消息引用优先于发送时及发送后的界面选区 ----
  await f.ui('canvas_select', { sessionId, nodeIds: [second] })
  await client.agent.request(M.sessionQueue.name, { sessionId, action: 'add', id: 'canvas-first', text: '修改第一段文稿', canvasNodes: [{ id: first, title: '第一段', nodeType: 'text' }], sendIfIdle: true })
  await until(() => sent().length === 1, 'first canvas input reaches engine')
  assert.deepEqual(await inputSelection(), [first])
  await f.ui('canvas_select', { sessionId, nodeIds: [second] })
  await f.design.canvas.setSelection(sessionId, { nodeIds: [second] }, 'other-window')
  assert.deepEqual(await inputSelection(), [first], '后续本地点击和其他窗口选择不能更换本轮目标')

  // ---- 后续轮次替换或清空快照，不能沿用旧目标 ----
  await client.agent.request(M.sessionQueue.name, { sessionId, action: 'add', id: 'canvas-second', text: '修改第二段文稿', canvasNodes: [{ id: second, title: '第二段', nodeType: 'text' }], sendIfIdle: true })
  await until(() => sent().length === 2, 'second canvas input reaches engine')
  await f.ui('canvas_select', { sessionId, nodeIds: [first] })
  assert.deepEqual(await inputSelection(), [second])
  await eventually(async () => (await client.agent.request<SessionHistoryPage>(M.sessionMessages.name, { sessionId })).session.status === 'idle', 'second canvas input completes')
  assert.equal((await client.prompt(sessionId, '这轮不引用画布对象')).stopReason, 'end_turn')
  assert.deepEqual(await inputSelection(), [], '新一轮没有引用时必须清除上一轮快照')
})

test('bound canvases keep input isolation in design, implementation and media profiles', async t => {
  const f = await startDesign(t)
  const client = f.client('bound-input')
  await client.init()
  const sessionId = await client.newSession({ capabilities: { design: { ...selection, designType: 'video' } } })
  const nodeId = (await f.ui<CanvasMediaResponse>('canvas_create_text', { sessionId, x: 0, y: 0 })).nodeIds[0]!
  const context = await f.design.sessions.context(sessionId)
  for (const profile of ['default', 'implementation', 'media']) {
    // 使用专家切换后的真实生命周期载荷；轮次目标归任务画布，不归专家。
    const request: CapabilitySessionRequest = {
      capability: 'design', sessionId, cwd: f.workspace, phase: 'active', payload: { ...context.payload, profile },
      mode: 'default', model: { supportsImages: false }, stopped: false, servers: {},
    }
    await f.design.session(request)
    await f.design.session({ ...request, phase: 'input', selection: { nodeIds: [nodeId] } })
    await f.design.canvas.setSelection(sessionId, { nodeIds: [] }, 'other-window')
    assert.deepEqual((await f.design.canvas.getSelection(sessionId)).selection.nodeIds, [nodeId], profile)
    await assert.rejects(f.design.session({ ...request, phase: 'input', selection: { nodeIds: ['missing-node'] } }), { data: { reason: 'canvas_node_not_found' } })
    assert.deepEqual((await f.design.canvas.getSelection(sessionId)).selection.nodeIds, [nodeId], '无效引用不能覆盖快照')
    await f.design.session({ ...request, phase: 'input', selection: { nodeIds: [] } })
    assert.deepEqual((await f.design.canvas.getSelection(sessionId)).selection.nodeIds, [], profile)
  }
})

test('input still rejects missing design canvases and ordinary media requests with canvas references', async t => {
  const f = await startDesign(t)
  const request: CapabilitySessionRequest = {
    capability: 'design', sessionId: 'missing-canvas', cwd: f.workspace, phase: 'input',
    mode: 'default', model: { supportsImages: false }, stopped: false, servers: {},
  }
  for (const profile of [undefined, 'default', 'implementation', 'media']) {
    const payload = profile ? { profile } : {}
    f.design.sessions.created(request.sessionId, request.cwd, payload)
    await assert.rejects(f.design.session({ ...request, payload, selection: { nodeIds: profile === 'media' ? ['missing-node'] : [] } }),
      { data: { reason: 'design_canvas_not_initialized' } })
  }
})

async function runningCanvas(t: TestContext, env?: Record<string, string>) {
  const f = await startDesign(t, { env })
  const client = f.client('running-canvas')
  await client.init()
  const sessionId = await client.newSession({ capabilities: { design: { ...selection, designType: 'video' } } })
  const first = (await f.ui<CanvasMediaResponse>('canvas_create_text', { sessionId, x: 0, y: 0 })).nodeIds[0]!
  const second = (await f.ui<CanvasMediaResponse>('canvas_create_text', { sessionId, x: 400, y: 0 })).nodeIds[0]!
  const queue = (action: string, args: Record<string, unknown> = {}) => client.agent.request<{ queue: { messages: unknown[]; submittingId?: string; dispatchingId?: string } }>(M.sessionQueue.name, { sessionId, action, ...args })
  const agentSelection = async () => {
    const result = await f.agentTool<{ selection: { nodeIds: string[] } }>(sessionId, 'monkeyai-canvas', 'canvas_get_selection', {})
    assert.notEqual(result.isError, true, result.text)
    return result.result!.selection.nodeIds
  }
  const restart = async () => {
    const canvas = () => f.currentConfig(sessionId)?.mcp_config.servers.find(server => server.name === 'monkeyai-canvas')
    const before = canvas()!.headers!.Authorization
    await f.restartDesign()
    await eventually(() => Boolean(canvas()?.headers?.Authorization && canvas()!.headers!.Authorization !== before), 'running session receives restarted canvas capability')
    return f.freshUi()
  }
  await queue('add', { id: 'original-target', text: 'hang\n修改第一段', canvasNodes: [{ id: first, title: '第一段', nodeType: 'text' }], sendIfIdle: true })
  await eventually(async () => {
    const current = (await queue('get')).queue
    return current.messages.length === 0 && !current.submittingId && !current.dispatchingId
  }, 'original input accepted')
  assert.deepEqual(await agentSelection(), [first])
  return { f, client, sessionId, first, second, queue, agentSelection, restart }
}

test('consumed steer changes the Agent target and a later unbound steer clears it', async t => {
  const { f, client, sessionId, first, second, queue, agentSelection, restart } = await runningCanvas(t)
  await queue('add', { id: 'new-target', text: '改为修改第二段', canvasNodes: [{ id: second, title: '第二段', nodeType: 'text' }] })
  await queue('sendNow', { id: 'new-target' })
  await eventually(async () => (await queue('get')).queue.messages.length === 0, 'engine consumes referenced steer')
  await f.ui('canvas_select', { sessionId, nodeIds: [first] })
  assert.deepEqual(await agentSelection(), [second])
  const ui = await restart()
  await ui('canvas_select', { sessionId, nodeIds: [first] })
  assert.deepEqual(await agentSelection(), [second], '重启恢复最近消费的插话目标')
  await queue('add', { id: 'clear-target', text: '先解释方案，不引用任何画布对象' })
  await queue('sendNow', { id: 'clear-target' })
  await eventually(async () => (await queue('get')).queue.messages.length === 0, 'engine consumes unbound steer')
  await ui('canvas_select', { sessionId, nodeIds: [first] })
  assert.deepEqual(await agentSelection(), [])
  const reopenedUi = await restart()
  await reopenedUi('canvas_select', { sessionId, nodeIds: [second] })
  assert.deepEqual(await agentSelection(), [], '重启不能将明确的空引用回退到界面选区')
  await client.cancel(sessionId)
})

test('a running canvas restores its original target after a capability restart', async t => {
  const { client, sessionId, first, second, agentSelection, restart } = await runningCanvas(t)
  const ui = await restart()
  await ui('canvas_select', { sessionId, nodeIds: [second] })
  assert.equal((await client.agent.request<SessionHistoryPage>(M.sessionMessages.name, { sessionId })).session.status, 'running')
  assert.deepEqual(await agentSelection(), [first])
  await client.cancel(sessionId)
})

test('an acknowledged but unconsumed steer cannot replace the running target, including after restart', async t => {
  const { client, sessionId, first, second, queue, agentSelection, restart } = await runningCanvas(t, { FAKE_ENGINE_STEER_MODE: 'missing' })
  await queue('add', { id: 'unconsumed-target', text: '修改第二段', canvasNodes: [{ id: second, title: '第二段', nodeType: 'text' }] })
  await queue('sendNow', { id: 'unconsumed-target' })
  assert.equal((await queue('get')).queue.messages.length, 1)
  assert.deepEqual(await agentSelection(), [first])
  const ui = await restart()
  await ui('canvas_select', { sessionId, nodeIds: [second] })
  assert.deepEqual(await agentSelection(), [first])
  await client.cancel(sessionId)
})

test('missing runtime selection retains compatibility but a failed lookup never falls back to cached or UI targets', async t => {
  const f = await startDesign(t)
  const client = f.client('selection-lookup')
  await client.init()
  const sessionId = await client.newSession({ capabilities: { design: { ...selection, designType: 'video' } } })
  const first = (await f.ui<CanvasMediaResponse>('canvas_create_text', { sessionId, x: 0, y: 0 })).nodeIds[0]!
  const second = (await f.ui<CanvasMediaResponse>('canvas_create_text', { sessionId, x: 400, y: 0 })).nodeIds[0]!
  const context = await f.design.sessions.context(sessionId)
  let inputSelection: CanvasSelection | undefined
  let failure: Error | undefined
  const sessions = new DesignSessions(async () => {
    if (failure) throw failure
    return { cwd: f.workspace, inputSelection }
  })
  sessions.created(sessionId, f.workspace, context.payload)
  const canvas = new DesignCanvasService(sessions, undefined, undefined, undefined, id => sessions.inputSelection(id))
  await canvas.setInputSelection(sessionId, { nodeIds: [first] })
  await canvas.setSelection(sessionId, { nodeIds: [second] })
  assert.deepEqual((await canvas.getSelection(sessionId)).selection.nodeIds, [first], '旧 runtime 缺字段时沿用冻结引用')
  inputSelection = { nodeIds: [] }
  assert.deepEqual((await canvas.getSelection(sessionId)).selection.nodeIds, [], '新 runtime 明确的空引用优先')
  inputSelection = { nodeIds: [second] }
  assert.deepEqual((await canvas.getSelection(sessionId)).selection.nodeIds, [second], '同一实例每次读取最新输入')
  failure = new Error('runtime lookup unavailable')
  await assert.rejects(canvas.getSelection(sessionId), failure)
})
