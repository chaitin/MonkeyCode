/**
 * [INPUT]: 依赖实际会话 store、延迟连接与取消请求替身。
 * [OUTPUT]: 验证点击时捕获准备或执行标识，连接等待不会改成下一轮。
 * [POS]: 界面取消意图回归；执行端原子匹配由 Go 测试覆盖。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { methods } from '@agentclientprotocol/sdk'
import { createSourceLoader } from './helpers/load-source.ts'

test('cancel captures a preparation before connecting and never retargets the subsequent execution', async () => {
  let connected!: (agent: unknown) => void
  const ready = new Promise(resolve => { connected = resolve })
  const calls: unknown[] = []
  const loader = createSourceLoader({
    '@/services/acp': { methods, connect: () => ready, setHandlers() {} },
    '@/services/acp/operations': { cancelWithRecovery: async (_agent: unknown, sessionId: string, target: unknown) => { calls.push({ sessionId, target }) } },
    '@/services/host': { host: {} },
  })
  const { useSessions } = loader.load(loader.source('features/sessions/store.ts'))
  const { emptyView } = loader.load(loader.source('features/sessions/transcript.ts'))
  const preparationId = randomUUID(), executionId = randomUUID()
  useSessions.setState({ views: { session: { ...emptyView('session', '/target'), queue: { paused: false, preparing: true, preparationId, submittingId: 'message', messages: [] } } } })
  const pending = useSessions.getState().cancel('session')
  useSessions.setState({ views: { session: { ...emptyView('session', '/target'), status: 'running', executionId } } })
  connected({})
  await pending
  assert.deepEqual(calls, [{ sessionId: 'session', target: { preparationId } }])
  await useSessions.getState().cancel('session')
  assert.deepEqual(calls[1], { sessionId: 'session', target: { executionId } })
})
