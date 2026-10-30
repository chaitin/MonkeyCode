/**
 * [INPUT]: 依赖真实会话 store、宿主能力开关与 ACP 请求替身。
 * [OUTPUT]: 验证创建回执提前交接、首条提交门禁及失败释放；验证关闭设计能力时可创建普通任务，现代版保留媒体与设计 profile。
 * [POS]: 会话创建边界回归；覆盖首条消息与能力不可用时的失败行为。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import type { DesignTaskSelection, NewSessionOptions } from '@monkeyai/protocol'
import type { HostFeatures } from '@monkeyai/host-bridge'
import { methods } from '@agentclientprotocol/sdk'
import { createSourceLoader } from './helpers/load-source.ts'

function fixture(features?: Pick<HostFeatures, 'design'>, designAvailable = true, queueWait?: Promise<unknown>) {
  const requests: { method: string; params: any }[] = []
  const unavailable = Object.assign(new Error('Invalid params'), { code: -32602, data: { capability: 'design', reason: 'capability_unavailable' } })
  const agent = { request: async (method: string, params: any) => {
    // 以 JSON 往返后的负载模拟线上请求，undefined 字段不会到达运行时。
    params = JSON.parse(JSON.stringify(params))
    requests.push({ method, params })
    if (method === methods.agent.session.new) {
      if (params._meta.capabilities?.design && !designAvailable) throw unavailable
      return { sessionId: 'created', _meta: { ...params._meta, cwd: params.cwd || '/profile/workspaces/chat' } }
    }
    if (method === '_monkeyai/session/queue' && params.action === 'add' && queueWait) return await queueWait
    return {}
  } }
  const loader = createSourceLoader({
    '@/services/acp': { connect: async () => agent, disconnect: () => {}, methods, setHandlers: () => {} },
    '@/services/host': { host: { features }, windowTarget: () => null },
  })
  const { useSessions: store } = loader.load(loader.source('features/sessions/store.ts'))
  return { store, requests, unavailable }
}

test('Win7 未注册设计能力时，默认目录和项目目录均能新建任务并提交首条消息', async t => {
  for (const cwd of ['', '/workspace/project']) {
    const f = fixture({ design: false }, false)
    t.after(() => f.store.getState().reset())
    const options: NewSessionOptions = { model: 'chat-model', profile: 'expert', mode: 'plan', ...(cwd ? { projectId: 'project' } : {}) }
    const attachment = { name: '说明.txt', uri: 'file:///workspace/说明.txt' }
    const id = await f.store.getState().create(cwd, '检查这个文件', options, [attachment])
    const creation = f.requests.find(request => request.method === methods.agent.session.new)!
    assert.deepEqual(creation.params, { cwd, mcpServers: [], _meta: options })
    assert.equal(f.store.getState().views[id].cwd, cwd || '/profile/workspaces/chat')
    assert.equal(f.store.getState().views[id].design, undefined)
    const message = f.requests.find(request => request.method === '_monkeyai/session/queue')!
    assert.equal(message.params.sessionId, id)
    assert.equal(message.params.text, '检查这个文件')
    assert.deepEqual(message.params.attachments, [attachment])
  }
})

test('创建回执先交给页面，首条消息仍提交中且保留本地占位，确认后才解除初始化', async t => {
  let resolve!: (value: unknown) => void
  let created!: (id: string) => void
  const ready = new Promise<string>(done => { created = done })
  const f = fixture({ design: false }, true, new Promise(done => { resolve = done }))
  t.after(() => f.store.getState().reset())
  let finished = false
  const result = f.store.getState().create('', 'Task', {}, [{ name: 'a.txt', uri: 'file:///a.txt' }], created).then((id: string) => { finished = true; return id })
  const id = await ready
  const view = f.store.getState().views[id]
  assert.equal(finished, false)
  assert.equal(view.initializing, true)
  assert.equal(view.sending, true)
  assert.equal(view.submission.text, 'Task')
  assert.equal(view.submission.attachments[0].name, 'a.txt')
  resolve({})
  assert.equal(await result, id)
  assert.equal(f.store.getState().views[id].initializing, false)
  assert.equal(f.store.getState().views[id].sending, false)
})

test('首条消息失败后解除初始化，创建回执不重复发布', async t => {
  let reject!: (error: Error) => void
  let created!: (id: string) => void
  const ready = new Promise<string>(done => { created = done })
  const f = fixture({ design: false }, true, new Promise((_done, fail) => { reject = fail }))
  t.after(() => f.store.getState().reset())
  const seen: string[] = []
  const result = f.store.getState().create('', 'Task', {}, [], (id: string) => { seen.push(id); created(id) })
  const failed = assert.rejects(result, /submission failed/)
  const id = await ready
  reject(new Error('submission failed'))
  await failed
  assert.deepEqual(seen, [id])
  assert.equal(f.store.getState().views[id].initializing, false)
  assert.equal(f.store.getState().views[id].sending, false)
})

test('现代宿主和未声明能力开关的旧宿主仍给普通任务启用媒体 profile', async t => {
  for (const features of [{ design: true }, undefined]) {
    const f = fixture(features)
    t.after(() => f.store.getState().reset())
    await f.store.getState().create('', 'Hello')
    // 普通任务的 design 是可选项（required:false）：设计能力不在线时照常建会话，只是没有生图工具
    assert.deepEqual(f.requests[0].params._meta.capabilities, { design: { profile: 'media', required: false } })
  }
})

test('现代宿主的显式设计选择原样传入创建请求', async t => {
  const f = fixture({ design: true })
  t.after(() => f.store.getState().reset())
  const design: DesignTaskSelection = { designType: 'prototype', designTypeSource: 'user', templateRef: null, designSystemRef: null, mediaModelId: null }
  await f.store.getState().create('/workspace', '设计页面', { design })
  assert.deepEqual(f.requests[0].params._meta.capabilities, { design })
})

test('现代宿主的设计进程暂时不可用时仍报错，不悄悄裁减任务能力', async t => {
  const f = fixture({ design: true }, false)
  t.after(() => f.store.getState().reset())
  await assert.rejects(f.store.getState().create('', 'Hello'), error => error === f.unavailable)
  assert.equal(f.requests.length, 1)
  assert.deepEqual(f.store.getState().sessions, [])
})
