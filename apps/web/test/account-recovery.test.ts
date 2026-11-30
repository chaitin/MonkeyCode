/**
 * [INPUT]: 依赖真实恢复提示、登录 hook、注入的配置存储与可控账号宿主。
 * [OUTPUT]: 验证重试、同账号授权、跨页面提示去重、旧运行时和远程设备动作。
 * [POS]: 工作台账号恢复回归；通过通知动作发起恢复，不发起真实账号授权。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
import { after, test } from 'node:test'
import assert from 'node:assert/strict'
import * as React from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { create } from 'zustand'
import { createMarkdownDom } from './helpers/markdown-dom.ts'
import { createSourceLoader, fakeTranslation } from './helpers/load-source.ts'
import type { ConfigView } from '../src/features/settings/store'

const dom = createMarkdownDom()
after(() => dom.close())
const { createRoot } = await import('react-dom/client')
const loader = createSourceLoader({})
const { recoveryAction, accountErrorAction } = loader.load(loader.source('features/auth/account-recovery.ts')) as typeof import('../src/features/auth/account-recovery')

function config(action: ConfigView['accountRecovery'], message?: string, connectionError?: boolean) {
  return { accountRecovery: action, models: { status: { error: message ?? null, connectionError } } } as ConfigView
}

test('account recovery separates an expired grant, unavailable service, permissions and old runtimes', () => {
  assert.equal(recoveryAction(config('sign_in')), 'sign_in')
  assert.equal(recoveryAction(config('retry')), 'retry')
  assert.equal(recoveryAction(config('', 'stale catalog error', true)), 'retry')
  assert.equal(recoveryAction(config('', 'HTTP 403')), undefined)
  assert.equal(recoveryAction(config(undefined, '暂时无法刷新登录状态，请检查网络或稍后重试')), 'retry')
  assert.equal(recoveryAction(config(undefined, '需要重新登录')), 'sign_in')
  assert.equal(recoveryAction(config(undefined, 'GET https://models.test/v1/chat: HTTP 401')), undefined)
  assert.equal(accountErrorAction(config('retry', 'catalog only', true), 'save failed'), undefined)
  assert.equal(accountErrorAction(null, '需要重新登录'), 'sign_in')
})

test('retry and same-account sign-in work in place across workspace and settings', async t => {
  const server = { kind: 'private', url: 'https://account.test' }
  const logins: unknown[] = [], navigations: unknown[] = []
  let remote = false, retries = 0
  let finishLogin!: () => void
  let finishRetry!: () => void
  const auth = create(() => ({
    account: { id: 'owner', server },
    login: async (target: unknown) => { logins.push(target); await new Promise<void>(resolve => { finishLogin = resolve }) },
    cancelLogin: async () => {},
  }))
  const settings = create(() => ({
    config: config(''),
    syncNow: async () => {
      retries++
      if (retries === 1) {
        await new Promise<void>(resolve => { finishRetry = resolve })
        throw new Error('catalog failure')
      }
      settings.setState({ config: config('') })
    },
  }))
  const translator = fakeTranslation().useTranslation()
  const Translation = ({ children }: { children: (t: typeof translator.t) => React.ReactNode }) => children(translator.t)
  type Notice = {
    title: React.ReactNode
    description?: React.ReactNode
    action?: { label: React.ReactNode; onClick(event: { preventDefault(): void }): void }
  }
  const feedback = new Map<string, Notice>()
  const text = (value: React.ReactNode) => React.isValidElement(value) && value.type === Translation ? renderToStaticMarkup(value) : value
  const publish = (title: React.ReactNode, options: Omit<Notice, 'title'> & { id: string }) => {
    feedback.set(options.id, {
      title: text(title), description: text(options.description),
      action: options.action && { ...options.action, label: text(options.action.label) },
    })
  }
  const navigate = (path: unknown) => { navigations.push(path) }
  const loader = createSourceLoader({
    '@hugeicons/core-free-icons': {},
    '@hugeicons/react': { HugeiconsIcon: () => null },
    sonner: { toast: { error: publish, loading: publish, dismiss: (id: string) => feedback.delete(id) } },
    'react-i18next': { Translation, useTranslation: () => translator },
    'react-router': { useNavigate: () => navigate },
    '@/services/host': { host: { kind: 'electron' }, windowTarget: () => remote ? { transport: 'relay' } : null },
    '@/entities/account/store': { useAuth: auth },
  })
  const { AccountRecovery } = loader.load(loader.source('features/auth/AccountRecovery.tsx'))
  const { reportAccountError, notifyError } = loader.load(loader.source('shared/notify-error.ts'))
  const node = document.createElement('div'), root = createRoot(node)
  t.after(async () => { await React.act(async () => root.unmount()) })
  const mount = (key: string) => React.act(async () => root.render(React.createElement(AccountRecovery, { key, settings })))
  const notice = () => feedback.get('account-recovery:owner')!
  const click = () => notice().action!.onClick({ preventDefault() {} })
  await mount('local')
  assert.equal(reportAccountError(new Error('需要重新登录'), 'other'), false)
  notifyError(new Error('需要重新登录'))
  assert.equal(notice().action?.label, 'settings.account.reLogin')
  await React.act(async () => settings.setState({ config: config('retry', 'catalog failure', true) }))
  notifyError(new Error('catalog failure'))
  assert.equal(feedback.size, 1)
  assert.equal(node.childElementCount, 0, '设置与工作台均不插入额外布局')
  const retry = notice().action!
  await React.act(async () => { click(); retry.onClick({ preventDefault() {} }) })
  assert.equal(notice().title, 'settings.recovery.retrying')
  assert.equal(retries, 1)
  await React.act(async () => finishRetry())
  assert.equal(notice().description, 'settings.recovery.stillUnavailable')
  await React.act(async () => settings.setState({ config: config('sign_in') }))
  await React.act(async () => click())
  assert.deepEqual(logins, [server])
  assert.equal(notice().title, 'login.preparing')
  assert.equal(feedback.size, 1)
  await React.act(async () => finishLogin())
  assert.deepEqual(navigations, [])
  assert.equal(retries, 2)
  assert.equal(feedback.size, 0)
  remote = true
  await mount('remote')
  await React.act(async () => settings.setState({ config: config('sign_in') }))
  assert.equal(notice().title, 'settings.recovery.deviceExpired')
  assert.equal(notice().action?.label, 'settings.recovery.retry')
})
