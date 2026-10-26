/**
 * [INPUT]: 依赖实际会话 store、历史分页和审批应答。
 * [OUTPUT]: 验证视图淘汰与重新读取，待审批视图保留至有效回答完成。
 * [POS]: 会话缓存生命周期回归；审批选项和等待时序遵守真实交互契约。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { createRequire } from 'node:module'
import type { SessionHistoryPage } from '@monkeyai/protocol'
import * as errors from '../src/shared/errors.ts'
import { createSourceLoader } from './helpers/load-source.ts'

const require = createRequire(import.meta.url)
const { create } = require('zustand')
const { methods } = require('@agentclientprotocol/sdk')

// 非当前会话的投影按最近打开顺序只保留少量；淘汰的会话再次打开时重新分页加载。

function fixture() {
  let handlers: any
  const pages: string[] = []
  const agent = {
    request: async (method: string, params: any): Promise<unknown> => {
      if (method === '_monkeyai/session/messages') {
        pages.push(params.sessionId)
        const page: SessionHistoryPage = {
          session: { id: params.sessionId, cwd: '/w', mode: 'auto', status: 'idle', createdAt: '', updatedAt: '' },
          messages: [{ id: params.sessionId + '-m', role: 'assistant', parts: [{ type: 'text', text: params.sessionId }], at: 0 }],
          toolCalls: {},
          olderCursor: null,
          newerCursor: null,
          eventSeq: 1,
        }
        return page
      }
      if (method === methods.agent.session.list) return { sessions: [] }
      if (method === methods.agent.session.new) return { sessionId: params._meta?.id ?? 'new', modes: { currentModeId: 'auto', availableModes: [] } }
      if (method === methods.agent.session.prompt) return { stopReason: 'end_turn' }
      return {}
    },
    notify: async () => {},
  }
  const acp = { connect: async () => agent, disconnect() {}, methods, setHandlers: (value: any) => { handlers = value } }
  // 画布 store 经 @/services/host 在加载时就去摸 window，这里没有 DOM，给个空宿主
  const loader = createSourceLoader({ zustand: { create }, '@/services/acp': acp, '@/shared/errors': errors, '@/services/host': { host: {} } })
  const { useSessions, MAX_INACTIVE_VIEWS } = loader.load(loader.source('features/sessions/store.ts'))
  useSessions.setState({ sessions: Array.from({ length: 12 }, (_, i) => ({ id: 's' + i, cwd: '/w', title: '', status: 'idle', updatedAt: '' })) })
  return { store: useSessions, limit: MAX_INACTIVE_VIEWS as number, pages, handlers: () => handlers }
}

test('opening many sessions keeps the current one plus the most recent few and reloads evicted ones on return', async () => {
  const f = fixture()
  for (let i = 0; i < 10; i++) await f.store.getState().open('s' + i)
  const views = Object.keys(f.store.getState().views)
  assert.equal(views.length, f.limit + 1)
  assert.deepEqual(views.sort(), ['s3', 's4', 's5', 's6', 's7', 's8', 's9'])
  // 回到被淘汰的会话：重新分页加载，并淘汰最久没打开的那个
  const before = f.pages.length
  await f.store.getState().open('s0')
  assert.equal(f.pages.length, before + 1)
  assert.equal(f.pages.at(-1), 's0')
  assert.ok(f.store.getState().views.s0)
  assert.equal(f.store.getState().views.s3, undefined)
  // 重新打开仍在内存里的会话也会刷新一页，但不额外淘汰
  await f.store.getState().open('s9')
  assert.equal(Object.keys(f.store.getState().views).length, f.limit + 1)
})

test('sessions waiting on the user survive eviction until their request is answered', async () => {
  const f = fixture()
  await f.store.getState().open('s0')
  const outcome = f.handlers().onPermission({ sessionId: 's0', toolCall: { toolCallId: 't' }, options: [{ optionId: 'allow', name: 'Allow once', kind: 'allow_once' }] })
  for (let i = 1; i <= 8; i++) await f.store.getState().open('s' + i)
  assert.ok(f.store.getState().views.s0, 'a pending approval keeps its projection alive')
  assert.equal(f.store.getState().views.s1, undefined)
  await f.store.getState().answer('s0', 'allow')
  assert.deepEqual(await outcome, { outcome: { outcome: 'selected', optionId: 'allow' } })
  await f.store.getState().open('s9')
  assert.equal(f.store.getState().views.s0, undefined, 'once answered the old projection can be evicted')
  f.store.getState().reset()
  assert.deepEqual(f.store.getState().views, {})
})
