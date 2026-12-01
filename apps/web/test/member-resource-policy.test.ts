/**
 * [INPUT]: 依赖真实账号代理、资源策略分区和隔离的 DOM。
 * [OUTPUT]: 验证策略兼容、账号隔离与刷新。验证提交被拒后重读策略并保留草稿。确认禁止时页头显示操作范围，新增共享受限时仍可管理原授权。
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

test('目录直接标出禁止的操作，加载和待审不显示禁止；个人创建与授权管理分开', async () => {
  const loader = createSourceLoader({
    '@hugeicons/core-free-icons': {}, '@hugeicons/react': { HugeiconsIcon: () => null },
    'react-i18next': fakeTranslation(),
  })
  const { ResourcePage, ResourceCreateButton } = loader.load(loader.source('pages/settings/ResourceList.tsx'))
  const { ResourceActions } = loader.load(loader.source('pages/settings/ResourceEditor.tsx'))
  const { ResourcePolicyContext } = loader.load(loader.source('pages/settings/ResourcePolicy.tsx'))
  const container = document.body.appendChild(document.createElement('div')), root = createRoot(container)
  let shareOpens = 0
  const actions = React.createElement(React.Fragment, null,
    React.createElement(ResourceCreateButton, { label: 'personal', memberWrite: true, onClick() {} }),
    React.createElement(ResourceCreateButton, { label: 'document', onClick() {} }))
  try {
    for (const [write, share, restriction] of [
      [undefined, undefined, undefined], ['approval', 'approval', undefined], ['deny', 'allow', 'write'],
      ['allow', 'deny', 'share'], ['deny', 'deny', 'both'], ['allow', 'allow', undefined],
    ] as const) {
      await React.act(async () => root.render(React.createElement(ResourcePolicyContext.Provider, {
        value: { kind: 'rule', policy: write && { rule: { write, share } }, pending: !write },
      }, React.createElement(ResourcePage, { section: 'rules', actions },
        React.createElement(ResourceActions, { name: 'A', onShare: () => shareOpens++ })))))
      const label = container.querySelector('.resource-policy-limit')
      assert.equal(label?.querySelector('.resource-limit-scope')?.textContent, restriction && 'settings.resources.sharing.restriction.' + restriction)
      if (restriction) assert.match(label!.getAttribute('aria-label')!, new RegExp('restriction\\.' + restriction))
      const [personal, documentButton] = container.querySelectorAll<HTMLButtonElement>('.resource-header-actions button')
      assert.equal(personal!.disabled, write === 'deny' || !write)
      assert.equal(personal!.hasAttribute('aria-description'), write === 'deny')
      assert.equal(documentButton!.disabled, false)
      const shareButton = container.querySelector<HTMLButtonElement>('button[aria-label*="sharing.title"]')!
      assert.equal(shareButton.hasAttribute('aria-description'), share === 'deny')
      if (share === 'deny') await React.act(async () => shareButton.click())
    }
    assert.equal(shareOpens, 2)
  } finally { await React.act(async () => root.unmount()); container.remove() }
})

test('保存时管理员收紧策略，读取新限制并保留原表单', async () => {
  const loader = createSourceLoader({
    '@hugeicons/core-free-icons': {}, '@hugeicons/react': { HugeiconsIcon: () => null },
    'react-i18next': fakeTranslation(),
  })
  const { ResourceDialog } = loader.load(loader.source('pages/settings/ResourceEditor.tsx'))
  const { ResourcePolicyContext } = loader.load(loader.source('pages/settings/ResourcePolicy.tsx'))
  const container = document.body.appendChild(document.createElement('div')), root = createRoot(container)
  let writes = 0, refreshes = 0
  function Page() {
    const [write, setWrite] = React.useState('allow')
    return React.createElement(ResourcePolicyContext.Provider, { value: {
      kind: 'rule', policy: { rule: { write, share: 'allow' } }, refresh() { refreshes++; setWrite('deny') },
    } }, React.createElement(ResourceDialog, {
      memberWrite: true, title: 'Rule', onClose: () => assert.fail('原表单应保留'),
      onSave: async () => { writes++; throw new Error('member_resource_denied') },
    }, React.createElement('input', { defaultValue: 'my draft' })))
  }
  try {
    await React.act(async () => root.render(React.createElement(Page)))
    const form = document.querySelector('form')!
    const save = form.querySelector<HTMLButtonElement>('button[type=submit]')!
    await React.act(async () => save.click())
    assert.equal(refreshes, 1)
    assert.match(document.querySelector('[role=dialog]')!.textContent!, /writeDenied/)
    assert.ok(save.disabled)
    assert.equal(form.querySelector('input')!.value, 'my draft')
    await React.act(async () => { form.dispatchEvent(new window.Event('submit', { bubbles: true, cancelable: true })) })
    assert.equal(writes, 1)
  } finally { await React.act(async () => root.unmount()); container.remove() }
})

test('审核策略迟到时目录保留原布局，页头说明可查看限制并重试', async () => {
  const loader = createSourceLoader({
    '@hugeicons/core-free-icons': {}, '@hugeicons/react': { HugeiconsIcon: () => null },
    'react-i18next': fakeTranslation(),
  })
  const { ResourcePage } = loader.load(loader.source('pages/settings/ResourceList.tsx'))
  const { ResourcePolicyContext } = loader.load(loader.source('pages/settings/ResourcePolicy.tsx'))
  const container = document.body.appendChild(document.createElement('div')), root = createRoot(container)
  let retries = 0
  const render = (policy?: typeof value, failed = false) => React.act(async () => root.render(
    React.createElement(ResourcePolicyContext.Provider, { value: { kind: 'expert', policy, failed, refresh: () => retries++ } },
      React.createElement(ResourcePage, { section: 'experts' }, React.createElement('ul', null, React.createElement('li', null, 'expert')))),
  ))
  try {
    await render()
    const page = container.querySelector('.resource-page')!
    const originalRows = [...page.children]
    await render(value)
    assert.deepEqual([...page.children], originalRows)
    assert.doesNotMatch(page.textContent!, /writeApproval|shareDenied/)
    await React.act(async () => page.querySelector<HTMLButtonElement>('.resource-heading button')!.click())
    const help = document.querySelector('[role=dialog]')!
    assert.match(help.textContent!, /settings.experts.hint/)
    assert.match(help.textContent!, /writeApproval/)
    assert.match(help.textContent!, /shareDenied/)
    await render(value, true)
    assert.deepEqual([...page.children], originalRows)
    await React.act(async () => help.querySelector('button')!.click())
    assert.equal(retries, 1)
  } finally { await React.act(async () => root.unmount()); container.remove() }
})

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
    '@hugeicons/core-free-icons': {}, '@hugeicons/react': { HugeiconsIcon: () => null },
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
