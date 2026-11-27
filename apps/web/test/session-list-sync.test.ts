/**
 * [INPUT]: 依赖真实会话 store、可控 ACP 通知与延迟列表响应。
 * [OUTPUT]: 验证跨窗口新任务、后台执行标记、专家身份与版本保序、创建回执保序及读取期间的增删同步与账号隔离。目标摘要拒绝旧版本，列表刷新保留本轮目标归属。
 * [POS]: 侧栏数据同步回归；不加载任务正文，不依赖页面刷新。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { methods } from '@agentclientprotocol/sdk'
import type { SessionStateNotification } from '@monkeyai/protocol'
import { createSourceLoader } from './helpers/load-source.ts'

function fixture() {
  let handlers: any
  const requests: string[] = []
  let respond: (method: string) => unknown = () => ({})
  const agent = { request: async (method: string) => { requests.push(method); return respond(method) } }
  const loader = createSourceLoader({
    '@/services/acp': { connect: async () => agent, disconnect() {}, methods, setHandlers(value: unknown) { handlers = value } },
    '@/services/host': { host: {}, windowTarget: () => null },
  })
  const { useSessions: store } = loader.load(loader.source('features/sessions/store.ts'))
  return { store, handlers, requests, respond: (value: typeof respond) => { respond = value } }
}

const created = (id = 'remote'): SessionStateNotification => ({
  sessionId: id, eventSeq: 1, finish: false,
  state: { cwd: '/target/workspace', projectId: 'project', isDefaultWorkspace: false, status: 'created', title: '', createdAt: '2026-10-29T10:00:00Z', updatedAt: '2026-10-29T10:00:00Z' },
})

test('另一个窗口创建任务后，侧栏直接接收摘要并跟随标题和状态，不读取正文', t => {
  const f = fixture()
  t.after(() => f.store.getState().reset())
  f.handlers.onSessionState(created())
  assert.equal(f.store.getState().sessions.length, 1)
  assert.equal(f.store.getState().sessions[0].projectId, 'project')
  assert.equal(f.store.getState().sessions[0].createdAt, created().state.createdAt)
  f.handlers.onSessionState({ ...created(), eventSeq: 2, state: { title: '远程新任务', titleSource: 'prompt', status: 'running' } })
  assert.equal(f.store.getState().sessions[0].title, '远程新任务')
  assert.equal(f.store.getState().sessions[0].status, 'running')
  f.handlers.onSessionState({ ...created(), eventSeq: 3, finish: true, state: { status: 'idle' } })
  assert.equal(f.store.getState().sessions[0].status, 'idle')
  assert.deepEqual(f.store.getState().views, {})
  assert.deepEqual(f.requests, [])
})

test('列表读取同时保留当前专家、配置版本和后台运行标记', async t => {
  const f = fixture()
  t.after(() => f.store.getState().reset())
  f.respond(() => ({ sessions: [{ sessionId: 'remote', cwd: '/target/workspace', _meta: { status: 'idle', expertId: 'expert-current', configurationRevision: 7, agentsRunning: true } }] }))
  await f.store.getState().refresh()
  const summary = f.store.getState().sessions[0]
  assert.equal(summary.expertId, 'expert-current')
  assert.equal(summary.configurationRevision, 7)
  assert.equal(summary.agentsRunning, true)
  assert.deepEqual(f.store.getState().views, {})
})

test('重连列表保留轮次间的活跃目标，旧目标快照不提前报完成', async t => {
  const f = fixture()
  t.after(() => f.store.getState().reset())
  const goal = { status: 'active', is_current: true, state_version: 5 }
  f.respond(() => ({ sessions: [{ sessionId: 'remote', cwd: '/workspace', _meta: { status: 'idle', goalSummary: goal } }] }))
  await f.store.getState().refresh()
  assert.deepEqual(f.store.getState().sessions[0].goalSummary, goal)
  f.handlers.onSessionState({ ...created(), state: { status: 'idle' }, eventSeq: 10, finish: true, goalSummary: { ...goal, status: 'complete', state_version: 4 } })
  assert.equal(f.store.getState().notifications.length, 0)
  f.handlers.onSessionState({ ...created(), state: {}, eventSeq: 11, goalSummary: { ...goal, status: 'complete', state_version: 6 } })
  assert.equal(f.store.getState().notifications.length, 1)
  assert.equal(f.store.getState().notifications[0].kind, 'success')
  assert.deepEqual(f.store.getState().views, {})
})

test('账号重置同时清理执行修订，不阻止新账号的较小序号', t => {
  const f = fixture()
  t.after(() => f.store.getState().reset())
  f.handlers.onSessionState({ ...created(), eventSeq: 100, state: { ...created().state, status: 'running' } })
  f.store.getState().reset()
  f.handlers.onSessionState({ ...created(), eventSeq: 1, state: { ...created().state, status: 'running' } })
  f.handlers.onSessionState({ ...created(), eventSeq: 2, state: { status: 'idle' }, finish: true })
  assert.equal(f.store.getState().notifications[0]?.kind, 'success')
})

test('目标暂停后的列表刷新保留本轮归属，之后的普通对话仍正常完成', async t => {
  const f = fixture()
  t.after(() => f.store.getState().reset())
  const active = { status: 'active', is_current: true, state_version: 1 }
  const paused = { ...active, status: 'paused', state_version: 2 }
  f.handlers.onSessionState({ ...created(), state: { ...created().state, status: 'running' }, goalSummary: active })
  f.handlers.onSessionState({ ...created(), eventSeq: 2, state: { status: 'running' }, goalSummary: paused })
  f.respond(() => ({ sessions: [{ sessionId: 'remote', cwd: '/workspace', _meta: { status: 'running', goalSummary: paused } }] }))
  await f.store.getState().refresh()
  f.handlers.onSessionState({ ...created(), eventSeq: 3, state: { status: 'idle' }, goalSummary: paused, finish: true })
  assert.deepEqual(f.store.getState().notifications, [])
  f.handlers.onSessionState({ ...created(), eventSeq: 4, state: { status: 'running' }, goalSummary: paused })
  f.handlers.onSessionState({ ...created(), eventSeq: 5, state: { status: 'idle' }, goalSummary: paused, finish: true })
  assert.equal(f.store.getState().notifications[0]?.kind, 'success')
})

test('列表确认输入已经开始执行时，准备记录仍能升级并报告真正完成', async t => {
  const f = fixture()
  t.after(() => f.store.getState().reset())
  f.handlers.onSessionState(created())
  f.handlers.onSessionState({ ...created(), eventSeq: 2, state: {}, queue: { paused: false, submittingId: 'input', preparing: true, messages: [{ id: 'input', text: '开始', attachments: [] }] } })
  f.respond(() => ({ sessions: [{ sessionId: 'remote', cwd: '/workspace', _meta: { status: 'running' } }] }))
  await f.store.getState().refresh()
  f.handlers.onSessionState({ ...created(), eventSeq: 3, state: { status: 'idle' }, finish: true })
  assert.equal(f.store.getState().notifications[0]?.kind, 'success')
})

test('列表读取重放旧通知时保留新专家，其他摘要字段仍同步，切回通用专家可清空身份', async t => {
  const f = fixture()
  t.after(() => f.store.getState().reset())
  f.handlers.onSessionState({ ...created(), state: { ...created().state, expertId: 'expert-first', configurationRevision: 4 } })
  let finish!: (value: unknown) => void
  f.respond(() => new Promise(resolve => { finish = resolve }))
  const reading = f.store.getState().refresh()
  await new Promise(resolve => setImmediate(resolve))
  f.handlers.onSessionState({ ...created(), eventSeq: 2, taskSummary: { agentsRunning: true }, state: { expertId: 'expert-old', configurationRevision: 2, title: '新标题' } })
  finish({ sessions: [{ sessionId: 'remote', cwd: '/target/workspace', _meta: { status: 'idle', expertId: 'expert-current', configurationRevision: 5 } }] })
  await reading
  const summary = f.store.getState().sessions[0]
  assert.equal(summary.expertId, 'expert-current')
  assert.equal(summary.configurationRevision, 5)
  assert.equal(summary.title, '新标题')
  assert.equal(summary.agentsRunning, true)
  f.handlers.onSessionState({ ...created(), eventSeq: 3, taskSummary: { agentsRunning: false }, state: { expertId: '', configurationRevision: 6 } })
  assert.equal(f.store.getState().sessions[0].expertId, '')
  assert.equal(f.store.getState().sessions[0].configurationRevision, 6)
  assert.equal(f.store.getState().sessions[0].agentsRunning, false)
  assert.deepEqual(f.requests, [methods.agent.session.list])
})

test('新任务通知保留设计类型、归档和子会话归属，重复通知只保留一行', t => {
  const f = fixture()
  t.after(() => f.store.getState().reset())
  const design = { ...created('design'), state: { ...created().state, pinned: true, archivedAt: '2026-10-29T11:00:00Z', capabilities: { design: { designType: 'prototype', canvasId: 'canvas' } } } }
  f.handlers.onSessionState(design)
  f.handlers.onSessionState(design)
  f.handlers.onSessionState({ ...created('child'), state: { ...created().state, parent: { sessionId: 'design' }, agent: { name: '助手' } } })
  const sessions = f.store.getState().sessions
  assert.equal(sessions.length, 2)
  assert.equal(sessions.find((s: any) => s.id === 'design').design.designType, 'prototype')
  assert.equal(sessions.find((s: any) => s.id === 'design').pinned, true)
  assert.equal(sessions.find((s: any) => s.id === 'design').archivedAt, '2026-10-29T11:00:00Z')
  assert.equal(sessions.find((s: any) => s.id === 'child').parent.sessionId, 'design')
})

test('本窗口创建回执晚于列表通知时不重复插入，也不覆盖已确认的状态和标题', async t => {
  const f = fixture()
  t.after(() => f.store.getState().reset())
  f.respond(method => {
    if (method !== methods.agent.session.new) return {}
    f.handlers.onSessionState({ ...created(), state: { ...created().state, title: '运行时标题', status: 'running' } })
    return { sessionId: 'remote', _meta: { cwd: '/target/workspace' } }
  })
  await f.store.getState().create('', '远程新任务')
  assert.deepEqual(f.store.getState().sessions.map((s: any) => s.id), ['remote'])
  assert.equal(f.store.getState().sessions[0].status, 'running')
  assert.equal(f.store.getState().sessions[0].title, '运行时标题')
  assert.equal(f.store.getState().sessions[0].createdAt, created().state.createdAt)
})

test('列表读取期间的创建回执只补缺失项，不覆盖快照中的执行状态', async t => {
  const f = fixture()
  t.after(() => f.store.getState().reset())
  let finish!: (value: unknown) => void
  f.respond(method => method === methods.agent.session.list
    ? new Promise(resolve => { finish = resolve })
    : { sessionId: 'remote', _meta: { cwd: '/target/workspace' } })
  const reading = f.store.getState().refresh()
  await new Promise(resolve => setImmediate(resolve))
  await f.store.getState().create('', '本机输入')
  finish({ sessions: [{ sessionId: 'remote', cwd: '/target/workspace', title: '运行时标题', _meta: { status: 'running', createdAt: created().state.createdAt } }] })
  await reading
  assert.equal(f.store.getState().sessions[0].status, 'running')
  assert.equal(f.store.getState().sessions[0].title, '运行时标题')
  assert.equal(f.store.getState().sessions[0].createdAt, created().state.createdAt)
})

test('列表读取期间的新增、改名和删除不被迟到快照覆盖，并合并并发读取', async t => {
  const f = fixture()
  t.after(() => f.store.getState().reset())
  let finish!: (value: unknown) => void
  f.respond(() => new Promise(resolve => { finish = resolve }))
  const first = f.store.getState().refresh()
  const second = f.store.getState().refresh()
  await new Promise(resolve => setImmediate(resolve))
  f.handlers.onSessionState(created())
  f.handlers.onSessionState({ ...created(), eventSeq: 2, state: { title: '最新标题', status: 'running' } })
  f.handlers.onSessionState(created('deleted'))
  f.handlers.onSessionDeleted('deleted')
  finish({ sessions: [{ sessionId: 'deleted', cwd: '/old' }, { sessionId: 'remote', cwd: '/old', title: '旧标题' }] })
  await Promise.all([first, second])
  assert.deepEqual(f.requests, [methods.agent.session.list])
  const sessions = f.store.getState().sessions
  assert.equal(sessions.length, 1)
  assert.equal(sessions[0].id, 'remote')
  assert.equal(sessions[0].title, '最新标题')
  assert.equal(sessions[0].status, 'running')
  assert.equal(sessions[0].cwd, '/target/workspace')
})

test('旧连接列表晚于新连接返回时，不能清空新任务或打断新连接的读取', async t => {
  const f = fixture()
  t.after(() => f.store.getState().reset())
  const reads: Array<(value: unknown) => void> = []
  f.respond(() => new Promise(resolve => { reads.push(resolve) }))
  const old = f.store.getState().refresh()
  await new Promise(resolve => setImmediate(resolve))
  f.store.getState().reset()
  const current = f.store.getState().refresh()
  await new Promise(resolve => setImmediate(resolve))
  f.handlers.onSessionState(created('current'))
  reads[0]!({ sessions: [{ sessionId: 'old', cwd: '/old' }] })
  await old
  const joined = f.store.getState().refresh()
  reads[1]!({ sessions: [] })
  await Promise.all([current, joined])
  assert.equal(reads.length, 2)
  assert.deepEqual(f.store.getState().sessions.map((s: any) => s.id), ['current'])
})

test('列表读取失败保留实时任务，下一次读取仍能成功', async t => {
  const f = fixture()
  t.after(() => f.store.getState().reset())
  let reject!: (error: Error) => void
  f.respond(() => new Promise((_, fail) => { reject = fail }))
  const reading = f.store.getState().refresh()
  await new Promise(resolve => setImmediate(resolve))
  f.handlers.onSessionState(created())
  const failed = assert.rejects(reading, /read failed/)
  reject(new Error('read failed'))
  await failed
  assert.equal(f.store.getState().sessions[0].id, 'remote')
  f.respond(() => ({ sessions: [{ sessionId: 'remote', cwd: '/target/workspace', title: '恢复后的任务' }] }))
  await f.store.getState().refresh()
  assert.equal(f.store.getState().sessions[0].title, '恢复后的任务')
})

test('未打开任务时，完成提醒仍等待后台子代理结束，连续队列不提前提示完成', t => {
  const f = fixture()
  t.after(() => f.store.getState().reset())
  const state = { ...created().state, status: 'running' }
  f.handlers.onSessionState({ ...created(), state })
  f.handlers.onSessionState({ ...created(), state: { status: 'idle' }, finish: true, taskSummary: { agentsRunning: true } })
  assert.deepEqual(f.store.getState().notifications, [])
  assert.equal(f.store.getState().sessions[0].agentsRunning, true)
  f.handlers.onSessionState({ ...created(), state: { status: 'idle' }, taskSummary: { agentsRunning: false, settled: true } })
  assert.equal(f.store.getState().notifications[0].kind, 'success')
  assert.equal(f.store.getState().sessions[0].agentsRunning, false)
  f.handlers.onSessionState({ ...created(), state })
  f.handlers.onSessionState({ ...created(), state: { status: 'idle' }, finish: true, queueContinues: true })
  assert.deepEqual(f.store.getState().notifications, [])
  assert.deepEqual(f.store.getState().views, {})
})

test('列表重读恢复后台运行标记，只含任务摘要的结束通知也能收尾', async t => {
  const f = fixture()
  t.after(() => f.store.getState().reset())
  f.respond(() => ({ sessions: [{ sessionId: 'remote', cwd: '/target/workspace', _meta: { status: 'idle', agentsRunning: true, processesRunning: true } }] }))
  await f.store.getState().refresh()
  assert.equal(f.store.getState().sessions[0].agentsRunning, true)
  assert.equal(f.store.getState().sessions[0].processesRunning, true)
  f.handlers.onSessionState({ ...created(), state: {}, taskSummary: { agentsRunning: false, processesRunning: true, settled: true } })
  assert.equal(f.store.getState().sessions[0].agentsRunning, false)
  assert.equal(f.store.getState().sessions[0].processesRunning, true)
  f.handlers.onSessionState({ ...created(), state: {}, taskSummary: { agentsRunning: false, processesRunning: false, settled: true } })
  assert.equal(f.store.getState().sessions[0].processesRunning, false)
  assert.equal(f.store.getState().notifications[0].kind, 'success')
  assert.deepEqual(f.store.getState().views, {})
})

test('完整任务通知和轻量摘要使用同一后台运行标记，后台命令不阻止完成', t => {
  const f = fixture()
  t.after(() => f.store.getState().reset())
  f.handlers.onSessionState(created())
  f.handlers.onSessionState({ ...created(), state: { tasks: [{ id: 'agent', type: 'agent', status: 'running' }] } })
  assert.equal(f.store.getState().sessions[0].agentsRunning, true)
  f.handlers.onSessionState({ ...created(), state: { tasks: [{ id: 'shell', type: 'process', status: 'running' }, { id: 'agent', type: 'agent', status: 'completed' }] } })
  assert.equal(f.store.getState().sessions[0].agentsRunning, false)
  assert.equal(f.store.getState().sessions[0].processesRunning, true)
})

test('计划归属变更后迟到的列表不能再次隐藏普通聊天', async t => {
  const f = fixture()
  t.after(() => f.store.getState().reset())
  const reads: Array<(value: unknown) => void> = []
  f.respond(() => new Promise(resolve => reads.push(resolve)))
  const old = f.store.getState().refresh()
  await new Promise(resolve => setImmediate(resolve))
  const current = f.store.getState().refresh(true)
  await new Promise(resolve => setImmediate(resolve))
  const chat = {sessionId:'chat', cwd:'/target/workspace'}
  reads[1]!({sessions:[chat]})
  await current
  reads[0]!({sessions:[{...chat, _meta:{scheduledSession:true}}]})
  await old
  assert.equal(f.store.getState().sessions[0].id,'chat')
  assert.equal(f.store.getState().sessions[0].scheduledSession, undefined)
})
