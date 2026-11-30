/**
 * [INPUT]: 依赖真实账号代理、资源策略分区和隔离的 DOM。
 * [OUTPUT]: 验证旧接口兼容、异常策略、账号切换、聚焦刷新和两类独立操作。
 * [POS]: 成员资源策略从服务端信封到设置入口的回归。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
import { after, test } from 'node:test'
import assert from 'node:assert/strict'
import * as React from 'react'
import { create } from 'zustand'
import { createSourceLoader, fakeTranslation } from './helpers/load-source.ts'
import { createMarkdownDom } from './helpers/markdown-dom.ts'

const dom = createMarkdownDom()
const { createRoot } = await import('react-dom/client')
after(() => dom.close())

const kinds = ['model', 'kb', 'skill', 'expert', 'connector', 'rule']
const value = Object.fromEntries(kinds.map(kind => [kind, { write: 'approval', share: 'deny' }]))

test('策略代理只将缺少接口视为兼容，拒绝不完整或未知的策略', async () => {
  const scope = { serverUrl: 'https://server.test', userId: 'me' }
  let response: unknown
  const loader = createSourceLoader({
    '@/services/acp': {},
    '@/services/host': { host: { kind: 'electron', accountRequest: async (method: string, params: unknown) => {
      assert.equal(method, '_monkeyai/resources/member-policy')
      assert.deepEqual(params, scope)
      return response
    } } },
  })
  const { readMemberResourcePolicy } = loader.load(loader.source('services/account.ts'))
  for (const old of [{ result: { unsupported: true } }, { error: { code: -32601, message: 'old runtime' } }]) {
    response = old
    assert.equal(await readMemberResourcePolicy(scope), null)
  }
  response = { result: { value } }
  assert.deepEqual(await readMemberResourcePolicy(scope), value)
  for (const invalid of [null, { model: value.model }, { ...value, kb: { write: 'yes', share: 'allow' } }]) {
    response = { result: { value: invalid } }
    await assert.rejects(readMemberResourcePolicy(scope), /invalid_member_resource_policy/)
  }
  response = { error: { code: -32603, message: 'forbidden' } }
  await assert.rejects(readMemberResourcePolicy(scope), /forbidden/)
})

test('切换账号或刷新时旧响应不能覆盖当前账号的写入与共享策略', async () => {
  const account = (id: string) => ({ user: { id }, server: { url: 'https://server.test' } })
  const useAuth = create(() => ({ account: account('a') }))
  const reads: { userId: string; resolve: (data: unknown) => void; reject: (e: Error) => void }[] = []
  const loader = createSourceLoader({
    'react-i18next': fakeTranslation(), '@/entities/account/store': { useAuth },
    '@/services/account': { readMemberResourcePolicy: ({ userId }: { userId: string }) => new Promise((resolve, reject) => reads.push({ userId, resolve, reject })) },
  })
  const { ResourceSettings } = loader.load(loader.source('pages/settings/ResourceSettings.tsx'))
  const { ResourcePolicyNotice, useResourcePolicy } = loader.load(loader.source('pages/settings/ResourcePolicy.tsx'))
  function Probe() {
    const { canWrite, canExpand } = useResourcePolicy()
    return React.createElement('div', { 'data-access': [canWrite, canExpand].join(',') }, React.createElement(ResourcePolicyNotice))
  }
  const container = document.body.appendChild(document.createElement('div')), root = createRoot(container)
  const access = () => container.firstElementChild?.getAttribute('data-access')
  try {
    await React.act(async () => root.render(React.createElement(ResourceSettings, { kind: 'model' }, React.createElement(Probe))))
    assert.equal(access(), 'false,false')
    await React.act(async () => useAuth.setState({ account: account('b') }))
    assert.deepEqual(reads.map(r => r.userId), ['a', 'b'])
    await React.act(async () => reads[1]!.resolve(value))
    assert.equal(access(), 'true,false')
    assert.match(container.textContent!, /writeApproval/)
    assert.match(container.textContent!, /shareDenied/)
    await React.act(async () => reads[0]!.resolve(null))
    assert.equal(access(), 'true,false')
    await React.act(async () => { window.dispatchEvent(new window.Event('focus')) })
    await React.act(async () => reads[2]!.reject(new Error('offline')))
    assert.equal(access(), 'true,false')
    assert.match(container.textContent!, /policyUnavailable/)
    await React.act(async () => container.querySelector('button')!.click())
    await React.act(async () => reads[3]!.resolve(null))
    assert.equal(access(), 'true,true')
    assert.equal(container.textContent, '')
  } finally { await React.act(async () => root.unmount()); container.remove() }
})
