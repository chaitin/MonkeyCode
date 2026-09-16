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
