import assert from 'node:assert/strict'
import { test } from 'node:test'
import { createSourceLoader } from './helpers/load-source.ts'

test('only a matching failed fork receipt permits a new attempt', async () => {
  const loader = createSourceLoader({})
  const api = loader.load(loader.source('services/acp/operations.ts')) as typeof import('../src/services/acp/operations')
  for (const [state, id, confirmed] of [['failed','original',true], ['outcome_unknown','original',false], ['failed','another',false]] as const) {
    const agent = { request: async (method: string) => { if (method === 'session/new') throw new Error('connection lost'); return { version: 1, method: 'session/new', operationId: id, state, error: {code:-1,message:'rejected'} } } }
    await assert.rejects(api.requestWithRecovery(agent as unknown as Parameters<typeof api.requestWithRecovery>[0], 'session/new', {_meta:{ chatFork:{},operationId:'original' }}), e => api.confirmedCreateFailure(e) === confirmed)
  }
})

test('分叉成功回执丢失后返回已创建的会话，只提交一次', async () => {
  const loader = createSourceLoader({})
  const api = loader.load(loader.source('services/acp/operations.ts')) as typeof import('../src/services/acp/operations')
  const calls: string[] = []
  const agent = { request: async (method: string) => {
    calls.push(method)
    if (method === 'session/new') throw new Error('connection lost')
    return { version: 1, operationId: 'original', method: 'session/new', state: 'completed', sessionId: 'child', result: { sessionId: 'child' } }
  } }
  assert.deepEqual(await api.requestWithRecovery(agent as unknown as Parameters<typeof api.requestWithRecovery>[0], 'session/new', { _meta: { chatFork: {}, operationId: 'original' } }), { sessionId: 'child' })
  assert.deepEqual(calls, ['session/new', '_monkeyai/operations/get'])
})

test('创建与首次查询都断线后，继续确认只查询原编号', async () => {
  const loader = createSourceLoader({})
  const api = loader.load(loader.source('services/acp/operations.ts')) as typeof import('../src/services/acp/operations')
  let connected = false, saved = ''
  const calls: string[] = []
  const agent = { request: async (method: string, params: Record<string, unknown>) => {
    calls.push(method)
    if (!connected) throw new Error('offline')
    assert.equal(params.operationId, 'original')
    return { version: 1, operationId: saved, method: 'session/new', state: 'completed', sessionId: 'child', result: { sessionId: 'child' } }
  } } as unknown as Parameters<typeof api.requestWithRecovery>[0]
  await assert.rejects(api.requestWithRecovery(agent, 'session/new', { _meta: { chatFork: {}, operationId: 'original' } }, undefined, id => { saved = id }))
  connected = true
  assert.deepEqual(await api.confirmChatFork(agent, saved), { sessionId: 'child' })
  assert.deepEqual(calls, ['session/new', '_monkeyai/operations/get', '_monkeyai/operations/get'])
})
