/**
 * [INPUT]: 依赖真实新建会话路径规则。
 * [OUTPUT]: 验证对话页沿用其项目、项目页保持不变、无项目或项目已删除与创建中页面回通用新会话，并保留编码路径。
 * [POS]: 新建会话入口的纯路径回归；不挂载侧栏或快捷键。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { newSessionPath } from '../src/app/shell/new-session.ts'

const projects: Record<string, string | undefined> = { s1: 'p1', s2: undefined, 'with space': 'project/2' }
const projectIdOfSession = (id: string) => projects[id]

test('a conversation opens the new session inside its project', () => {
  assert.equal(newSessionPath('/sessions/s1', projectIdOfSession), '/projects/p1')
})

test('a conversation without a project falls back to the general new session', () => {
  assert.equal(newSessionPath('/sessions/s2', projectIdOfSession), '/')
  assert.equal(newSessionPath('/sessions/unknown', projectIdOfSession), '/')
})

test('a project page keeps the routed project', () => {
  assert.equal(newSessionPath('/projects/p1', projectIdOfSession), '/projects/p1')
})

test('creation and unrelated pages use the general new session', () => {
  assert.equal(newSessionPath('/sessions/creating/abc', projectIdOfSession), '/')
  assert.equal(newSessionPath('/', projectIdOfSession), '/')
  assert.equal(newSessionPath('/settings/account', projectIdOfSession), '/')
})

test('encoded session ids are decoded before lookup and project ids stay encoded', () => {
  assert.equal(newSessionPath('/sessions/with%20space', projectIdOfSession), '/projects/project%2F2')
})

test('a deleted project falls back to the general new session instead of a missing project page', () => {
  const existing = (id: string) => id === 'project/2'
  assert.equal(newSessionPath('/sessions/s1', projectIdOfSession, existing), '/', 'p1 no longer exists')
  assert.equal(newSessionPath('/sessions/with%20space', projectIdOfSession, existing), '/projects/project%2F2')
  assert.equal(newSessionPath('/sessions/unknown', projectIdOfSession, () => false), '/')
})
