/**
 * [INPUT]: 真实任务结果、会话 reducer、分页与等待提示转换。
 * [OUTPUT]: 验证清单来源、未加载创建记录的恢复、分页裁剪、名称迟到与旧快照隔离，以及批次等待的真实活动子调用。
 * [POS]: 任务名称的跨会话数据接线回归，不连接运行时。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import type { SessionHistoryPage, SessionStateNotification, StoredToolCall } from '@monkeyai/protocol'
import type { SessionView, ViewToolCall } from '../src/features/sessions/types.ts'
import { taskUpdateSubjects } from '../src/entities/tool-call/task-subjects.ts'
import * as presentation from '../src/entities/tool-call/presentation.ts'
import { createSourceLoader } from './helpers/load-source.ts'

const loader = createSourceLoader({ '@/entities/tool-call/presentation': presentation })
const { emptyView, applyPage, applyState, MAX_HISTORY_PAGES } = loader.load(loader.source('features/sessions/transcript.ts'))
const { sessionTaskSubjects } = loader.load(loader.source('features/sessions/task-subjects.ts'))
const { steerWaitReason } = loader.load(loader.source('features/sessions/steer-wait.ts'))

function reference(name = 'TaskUpdate'): StoredToolCall {
  return { id: 'reference', name, kind: 'other', startedAt: 1, title: name + ' task-1', status: 'in_progress', input: { task_id: 'task-1', status: 'completed' } }
}
function page(eventSeq: number, taskSubjects?: Record<string, string>): SessionHistoryPage {
  return {
    session: { id: 's', cwd: '/w', mode: 'auto', status: 'running', createdAt: '', updatedAt: '', ...(taskSubjects ? { taskSubjects } : {}) },
    messages: [{ id: 'm' + eventSeq, role: 'assistant', at: eventSeq, parts: [{ type: 'tool_call', toolCallId: 'reference' }] }],
    toolCalls: { reference: reference() },
    olderCursor: 'older-' + eventSeq, newerCursor: null, eventSeq,
  }
}
function batch(children: StoredToolCall[]): SessionView {
  const parent: StoredToolCall = { id: 'batch', name: 'ExecuteCode', kind: 'other', startedAt: 1, title: 'ExecuteCode', status: 'in_progress', summary: '外层小结 task-1', input: { code: 'await tools.TaskOutput({ task_id: "task-1" })' } }
  const calls = [parent, ...children.map(call => ({ ...call, parentToolCallId: call.parentToolCallId ?? parent.id }))]
  return {
    ...emptyView('s', '/w'),
    taskSubjects: { 'task-1': '检查兼容性' },
    toolCalls: Object.fromEntries(calls.map(call => [call.id, call])),
    messages: [{ id: 'm', role: 'assistant', at: 2, parts: calls.map(call => ({ type: 'tool_call', toolCallId: call.id })) }],
  }
}
function names(view: SessionView) { return sessionTaskSubjects(view) as ReadonlyMap<string, string> }
function state(eventSeq: number, taskSubjects: Record<string, string>): SessionStateNotification {
  return { sessionId: 's', state: { taskSubjects }, eventSeq, finish: false }
}

test('任务列表仅采纳真实清单名称，剥离依赖后缀并保留名称中的破折号', () => {
  const list: ViewToolCall = {
    id: 'list', name: 'TaskList', title: '', status: 'completed',
    output: '- task-1 [manual]: pending — 检查布局 [blocked by: agent-1]\r\n- task-2 [manual]: completed — 页面 — 兼容验证 [deps: task-1]\n- process-1 [process]: error — Exit code: 1\n- agent-1 [agent]: running — name: 代理 — description: 不作为名称',
  }
  const before = structuredClone(list)
  assert.deepEqual([...taskUpdateSubjects([list])], [['task-1', '检查布局'], ['task-2', '页面 — 兼容验证']])
  for (const invalid of [{ ...list, status: 'failed' as const }, { ...list, outputTruncated: true }, { ...list, name: 'ExecuteCode' }, { ...list, output: 'No tasks.' }]) assert.equal(taskUpdateSubjects([invalid]).size, 0)
  assert.deepEqual(list, before)
})

test('只恢复最新页也能显示旧任务名称，旧读取结果不能覆盖全会话当前名称', () => {
  const history = page(20, { 'task-1': '检查兼容性' })
  history.toolCalls.oldGet = { id: 'oldGet', name: 'TaskGet', kind: 'other', startedAt: 1, title: '', status: 'completed', output: JSON.stringify({ task: { id: 'task-1', subject: '过期名称' } }) }
  history.messages[0].parts.unshift({ type: 'tool_call', toolCallId: 'oldGet' })
  const view = applyPage(emptyView('s', '/w'), history, 'latest', []) as SessionView
  assert.equal(names(view).get('task-1'), '检查兼容性')
  assert.equal(presentation.describeTool(view.toolCalls.reference, '', undefined, view.tasks, names(view)).summary, '检查兼容性')
  assert.deepEqual(steerWaitReason(view), { kind: 'tool', action: 'taskUpdate', summary: '检查兼容性' })
})

test('整段替换和超过八页的裁剪均保留会话任务名称', () => {
  let view = applyPage(emptyView('s', '/w'), page(1, { 'task-1': '检查布局' }), 'latest', []) as SessionView
  for (let seq = 2; seq <= MAX_HISTORY_PAGES + 2; seq++) view = applyPage(view, page(seq), 'newer', [])
  assert.equal(view.pages.length, MAX_HISTORY_PAGES)
  assert.equal(view.messages.some(message => message.id === 'm1'), false)
  assert.equal(names(view).get('task-1'), '检查布局')
  view = applyPage(view, page(40), 'latest', [])
  assert.deepEqual(view.messages.map(message => message.id), ['m40'])
  assert.equal(names(view).get('task-1'), '检查布局')
  assert.equal(names(emptyView('other', '/w')).size, 0)
})

test('迟到名称更新共用映射缓存，旧状态和旧历史页不能把重命名改回去', () => {
  let view = applyPage(emptyView('s', '/w'), page(1), 'latest', []) as SessionView
  assert.equal(names(view).size, 0)
  view = applyState(view, state(3, { 'task-1': '新名称' }))
  assert.equal(names(view).get('task-1'), '新名称')
  view = applyState(view, state(2, { 'task-1': '旧状态名称' }))
  view = applyPage(view, page(2, { 'task-1': '旧历史名称' }), 'older', [])
  assert.equal(names(view).get('task-1'), '新名称')
  assert.equal(steerWaitReason(view).summary, '新名称')
})

test('查看结果、停止及更新共用清单来源，未知名称时连旧标题也不能回显 ID', () => {
  for (const [name, action] of [['TaskOutput', 'taskOutput'], ['TaskStop', 'taskStop'], ['TaskUpdate', 'taskUpdate']]) {
    const call = reference(name)
    const unknown: SessionView = { ...emptyView('s', '/w'), toolCalls: { reference: call }, messages: [{ id: 'm', role: 'assistant', at: 2, parts: [{ type: 'tool_call', toolCallId: call.id }] }] }
    assert.deepEqual(steerWaitReason(unknown), { kind: 'tool', action, summary: '' })
    const list: ViewToolCall = { id: 'list', name: 'TaskList', title: '', status: 'completed', output: '- task-1 [manual]: in_progress — 检查布局' }
    const known: SessionView = { ...unknown, toolCalls: { list, reference: call }, messages: [{ id: 'list-message', role: 'assistant', at: 1, parts: [{ type: 'tool_call', toolCallId: 'list' }] }, ...unknown.messages] }
    assert.deepEqual(steerWaitReason(known), { kind: 'tool', action, summary: '检查布局' })
    assert.deepEqual(presentation.describeToolBatch([call], '', undefined, '，', known.tasks, names(known)), [{ action, summary: '检查布局', fullSummary: '检查布局' }])
    assert.equal(call.input && (call.input as { task_id: string }).task_id, 'task-1')
  }
})

test('批次父子同时运行时，查看、停止及更新的等待提示显示实际任务名称', () => {
  for (const [name, action] of [['TaskOutput', 'taskOutput'], ['TaskStop', 'taskStop'], ['TaskUpdate', 'taskUpdate']]) {
    for (const status of ['pending', 'in_progress'] as const) {
      const view = batch([{ ...reference(name), status }])
      const before = structuredClone(view.toolCalls)
      assert.deepEqual(steerWaitReason(view), { kind: 'tool', action, summary: '检查兼容性' })
      assert.deepEqual(view.toolCalls, before)
    }
  }
})

test('批次等待缺少名称时仅显示子调用动作，名称迟到后原位补全', () => {
  for (const [name, action] of [['TaskOutput', 'taskOutput'], ['TaskStop', 'taskStop'], ['TaskUpdate', 'taskUpdate']]) {
    let view = { ...batch([reference(name)]), taskSubjects: {} }
    assert.deepEqual(steerWaitReason(view), { kind: 'tool', action, summary: '' })
    view = applyState(view, state(3, { 'task-1': '检查兼容性' }))
    assert.deepEqual(steerWaitReason(view), { kind: 'tool', action, summary: '检查兼容性' })
  }
})

test('混合及嵌套批次只等待仍在运行的最内层工具', () => {
  const view = batch([
    { ...reference('Read'), id: 'done', status: 'completed', input: { file_path: 'README.md' } },
    { ...reference('TaskStop'), id: 'failed', status: 'failed' },
    { ...reference('ExecuteCode'), id: 'inner', summary: '内部批次小结' },
    { ...reference('TaskOutput'), parentToolCallId: 'inner' },
  ])
  assert.deepEqual(steerWaitReason(view), { kind: 'tool', action: 'taskOutput', summary: '检查兼容性' })
})

test('批次中的活动子代理保留代理等待提示', () => {
  const view = batch([{ ...reference('Agent'), input: { description: '检查兼容性' } }])
  assert.deepEqual(steerWaitReason(view), { kind: 'agent', summary: '检查兼容性' })
})

test('子调用全部结束后等待仍在运行的父脚本，全部结束后等待模型', () => {
  const view = batch([
    { ...reference('TaskOutput'), status: 'completed' },
    { ...reference('TaskStop'), id: 'failed', status: 'failed' },
  ])
  view.toolCalls.batch = { ...view.toolCalls.batch, summary: '整理结果' }
  assert.deepEqual(steerWaitReason(view), { kind: 'tool', action: 'executeCode', summary: '整理结果' })
  view.toolCalls.batch = { ...view.toolCalls.batch, status: 'completed' }
  assert.deepEqual(steerWaitReason(view), { kind: 'model' })
})
