import { test } from 'node:test'
import assert from 'node:assert/strict'
import type { SessionInfo, StoredToolCall } from '@monkeyai/protocol'
import { applyTaskNotification, settleTask } from './session-tasks.ts'

const session = (): SessionInfo => ({
  id: 'parent', cwd: '/workspace', mode: 'auto', status: 'idle', createdAt: '', updatedAt: '',
  tasks: [{ id: 'original-call', type: 'agent', status: 'completed', subject: 'Original task', agentId: 'agent-1', sessionId: 'child', agentType: 'explore', background: true, toolCallId: 'original-call', startedAt: 10, finishedAt: 20 }],
})
const resume = (id = 'send-1'): StoredToolCall => ({ id, name: 'SendMessage', title: 'SendMessage', kind: 'other', status: 'completed', startedAt: 30, endedAt: 40, input: { to: 'explorer', message: 'Check again', summary: 'Follow-up task' }, output: JSON.stringify({ agentId: 'agent-1', status: 'async_launched' }) })

test('a successful continuation reopens the same agent task and completes through its next notification', () => {
  const info = session()
  const reopened = settleTask(info, resume(), 40)!
  assert.equal(info.tasks?.length, 1)
  assert.equal(reopened.id, 'original-call')
  assert.equal(reopened.toolCallId, 'original-call')
  assert.equal(reopened.lastToolCallId, 'send-1')
  assert.equal(reopened.sessionId, 'child')
  assert.equal(reopened.subject, 'Follow-up task')
  assert.equal(reopened.status, 'running')
  assert.equal(reopened.startedAt, 40)
  assert.equal(reopened.finishedAt, undefined)
  applyTaskNotification(info, { task_type: 'agent', task_id: 'agent-1', status: 'completed' }, 50)
  assert.equal(info.tasks?.[0].status, 'completed')
  assert.equal(info.tasks?.[0].finishedAt, 50)
  settleTask(info, resume(), 60)
  assert.equal(info.tasks?.[0].status, 'completed', 'replaying the same launch result does not reopen a finished run')
  settleTask(info, resume('send-2'), 70)
  assert.equal(info.tasks?.[0].status, 'running')
  assert.equal(info.tasks?.[0].startedAt, 70)
  assert.equal(info.tasks?.[0].finishedAt, undefined)
  applyTaskNotification(info, { task_type: 'agent', agent_id: 'agent-1', status: 'stopped' }, 80)
  assert.equal(info.tasks?.[0].status, 'stopped')
})

test('failed, rejected or malformed SendMessage results never revive a task', () => {
  for (const change of [{ isError: true }, { output: 'Agent is still running' }, { output: '{invalid' }, { output: JSON.stringify({ status: 'error', agentId: 'agent-1' }) }, { output: JSON.stringify({ status: 'async_launched' }) }]) {
    const info = session()
    const before = structuredClone(info)
    assert.equal(settleTask(info, { ...resume(), ...change }, 40), undefined)
    assert.deepEqual(info, before)
  }
})

test('a confirmed continuation can be tracked even when its initial launch is unavailable', () => {
  const info = session()
  info.tasks = []
  const task = settleTask(info, resume(), 40)!
  assert.equal(task.agentId, 'agent-1')
  assert.equal(task.status, 'running')
  assert.equal(task.background, true)
  assert.equal(task.subject, 'Follow-up task')
  applyTaskNotification(info, { task_type: 'agent', task_id: 'agent-1', status: 'error' }, 50)
  assert.equal(info.tasks[0].status, 'error')
})

test('a foreground command promoted to the background is tracked as a running process task', () => {
  const info: SessionInfo = { ...session(), tasks: [] }
  const promoted: StoredToolCall = { id: 'cmd-1', name: 'Cmd', title: 'Cmd', kind: 'execute', status: 'completed', startedAt: 30, endedAt: 40, input: { command: 'npm run package', description: 'Package app' }, output: JSON.stringify({ status: 'running', task_id: 'proc-1', task_type: 'process' }) }
  const task = settleTask(info, promoted, 40)!
  assert.equal(task.type, 'process')
  assert.equal(task.id, 'proc-1')
  assert.equal(task.status, 'running')
  assert.equal(task.subject, 'Package app')
  applyTaskNotification(info, { task_type: 'process', task_id: 'proc-1', status: 'completed', exit_code: 0 }, 50)
  assert.equal(info.tasks?.[0].status, 'completed')
  assert.equal(info.tasks?.[0].exitCode, 0)
})

test('command output that merely looks like a task handle is not a task', () => {
  const handle = JSON.stringify({ status: 'running', task_id: 'proc-9', task_type: 'process' })
  const quick: StoredToolCall = { id: 'bash-2', name: 'Bash', title: 'Bash', kind: 'execute', status: 'completed', startedAt: 30, endedAt: 31, input: { command: 'echo' }, output: '{"status":"running"}' }
  const read: StoredToolCall = { id: 'read-1', name: 'Read', title: 'Read', kind: 'read', status: 'completed', startedAt: 30, endedAt: 31, input: { file_path: '/workspace/fixture.json' }, output: handle }
  const mcp: StoredToolCall = { id: 'mcp-1', name: 'mcp__ci__status', title: 'status', kind: 'other', status: 'completed', startedAt: 30, endedAt: 31, input: {}, output: handle }
  for (const call of [quick, read, mcp]) {
    const info: SessionInfo = { ...session(), tasks: [] }
    assert.equal(settleTask(info, call, 31), undefined)
    assert.deepEqual(info.tasks, [])
  }
})
