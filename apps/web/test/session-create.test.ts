/**
 * [INPUT]: 依赖真实会话 store、宿主能力开关与 ACP 请求替身。
 * [OUTPUT]: 验证关闭设计能力时可创建普通任务，现代版保留媒体与设计 profile。
 * [POS]: 会话创建边界回归；覆盖首条消息与能力不可用时的失败行为。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import type { DesignTaskSelection, NewSessionOptions } from '@monkeyai/protocol'
import type { HostFeatures } from '@monkeyai/host-bridge'
import { methods } from '@agentclientprotocol/sdk'
import { createSourceLoader } from './helpers/load-source.ts'

function fixture(features?: Pick<HostFeatures, 'design'>, designAvailable = true) {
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
