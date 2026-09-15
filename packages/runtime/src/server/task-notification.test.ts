import { test } from 'node:test'
import assert from 'node:assert/strict'
import { taskNotificationText } from '../engines/ohmyagent/task-notification.ts'

test('background agent notifications name the agent and translate the status', () => {
  assert.equal(taskNotificationText({ task_id: 't1', task_type: 'agent', agent_id: 't1', description: '审查改动', status: 'completed' }), '后台子代理「审查改动」已完成')
  assert.equal(taskNotificationText({ task_id: 't1', task_type: 'agent', agent_id: 't1', agent_type: 'explore', status: 'stopped' }), '后台子代理「explore」已停止')
  assert.equal(taskNotificationText({ task_id: 't1', task_type: 'agent', agent_id: 't1', name: 'reviewer', status: 'error' }), '后台子代理「reviewer」出错')
})

test('background process notifications report readiness and exit codes', () => {
  assert.equal(taskNotificationText({ task_id: 'p1', task_type: 'process', description: '启动开发服务器', status: 'matched', pattern: 'listening' }), '后台命令「启动开发服务器」已就绪（匹配 listening）')
  assert.equal(taskNotificationText({ task_id: 'p1', task_type: 'process', description: '启动开发服务器', status: 'completed', exit_code: 0 }), '后台命令「启动开发服务器」已完成，退出码 0')
  assert.equal(taskNotificationText({ task_id: 'p1', task_type: 'process', status: 'error', exit_code: 1 }), '后台命令「p1」出错，退出码 1')
})
