import assert from 'node:assert/strict'
import { test } from 'node:test'
import { methods } from '@agentclientprotocol/sdk'
import { createSourceLoader } from './helpers/load-source.ts'

test('没有收到列表通知时，分叉返回新编号，并把新旧聊天同时留在项目中', async t => {
  const agent = { request: async () => ({ sessionId: 'child', _meta: { cwd: '/blog', projectId: 'p', title: '搭建个人博客' } }) }
  const loader = createSourceLoader({
    '@/services/acp': { connect: async () => agent, disconnect() {}, methods, setHandlers() {} },
    '@/services/host': { host: {}, windowTarget: () => null },
  })
  const { useSessions: store } = loader.load(loader.source('features/sessions/store.ts'))
  t.after(() => store.getState().reset())
  const source = { id: 'source', cwd: '/blog', projectId: 'p', title: '优化个人博客', status: 'idle', updatedAt: '' }
  store.setState({ sessions: [source] })
  const id = await store.getState().forkChat(source.id, 'answer', 'shared', 'op', () => {})
  assert.equal(id, 'child')
  const [child, original] = store.getState().sessions
  assert.equal(child.id, id)
  assert.equal(child.projectId, 'p')
  assert.equal(child.title, '搭建个人博客')
  assert.deepEqual(original, source)
})
