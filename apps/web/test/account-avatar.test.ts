/**
 * [INPUT]: 依赖真实账号头像、品牌状态、React DOM 与可控宿主替身。
 * [OUTPUT]: 验证个人头像优先与缓存、所属服务器品牌回退、图片失败及迟到响应隔离。
 * [POS]: 账号实体头像展示的回归；不碰真实网络。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
import { test, type TestContext } from 'node:test'
import assert from 'node:assert/strict'
import * as React from 'react'
import type { AuthUser, Branding, ServerConfig } from '@monkeyai/host-bridge'
import { createMarkdownDom } from './helpers/markdown-dom.ts'
import { createSourceLoader, fakeTranslation } from './helpers/load-source.ts'
import { UI_TEST_TIMEOUT } from './helpers/timeouts.ts'

const DEFAULT = '/logo.png'
const PICTURE = 'data:image/png;base64,QUJD'
const serverA: ServerConfig = { kind: 'private', url: 'https://a.invalid' }
const serverB: ServerConfig = { kind: 'private', url: 'https://b.invalid' }
const brandA: Branding = { productName: 'A', workspaceName: 'Team A', logoDataUrl: 'data:image/png;base64,brandA' }
const brandB: Branding = { productName: 'B', workspaceName: 'Team B', logoDataUrl: 'data:image/png;base64,brandB' }

async function fixture(t: TestContext) {
  const dom = createMarkdownDom()
  const { createRoot } = await import('react-dom/client')
  const calls: string[] = []
  const answers = new Map<string, () => Promise<unknown>>()
  const brands = new Map<string, Branding>([[serverA.url, brandA], [serverB.url, brandB]])
  const brandingCalls: string[] = []
  const host = {
    getBranding: async (server: ServerConfig) => { brandingCalls.push(server.url); return brands.get(server.url) ?? null },
    fetchRemoteImage: async (url: string) => {
      calls.push(url)
      const answer = answers.get(url)
      if (!answer) throw new Error('unexpected avatar url ' + url)
      return answer()
    },
  }
  const loader = createSourceLoader({
  '@/entities/branding/oem': { oemBrand: () => ({ acceptBrandOverride: true }) },
    'react-i18next': fakeTranslation(),
    '@/services/host': { host, windowTarget: () => null },
  })
  const { AccountAvatar } = loader.load(loader.source('entities/account/AccountAvatar.tsx'))
  const { useAuth } = loader.load(loader.source('entities/account/store.ts'))
  const container = document.createElement('div')
  document.body.append(container)
  const root = createRoot(container)
  t.after(async () => {
    await React.act(async () => root.unmount())
    dom.close()
  })
  const sources = () => Array.from(container.querySelectorAll('img.avatar'), img => img.getAttribute('src'))
  const render = async (entries: { user?: AuthUser | null; server?: ServerConfig | null }[]) => {
    await React.act(async () => {
      root.render(React.createElement('div', null, entries.map((entry, index) => React.createElement(AccountAvatar, { key: index, ...entry, className: 'avatar' }))))
      await new Promise(resolve => setImmediate(resolve))
    })
    return sources()
  }
  return {
    calls, answers, brands, brandingCalls, render, sources,
    select: async (server: ServerConfig | null) => {
      await React.act(async () => { useAuth.setState({ account: server ? { id: server.url, server } : null }) })
    },
    failImage: async (index = 0) => {
      await React.act(async () => { container.querySelectorAll('img.avatar')[index]!.dispatchEvent(new window.Event('error')) })
    },
  }
}

test('个人头像经宿主读取并缓存，未提供品牌时回退内置 Logo，失败后重挂载可重试', { timeout: UI_TEST_TIMEOUT }, async t => {
  const { render, calls, answers } = await fixture(t)

  // 无头像且无目标服务器时使用内置 Logo，不抓取个人图片。
  assert.deepEqual(await render([{ user: { id: 'u1', name: 'A' } }, { user: null }]), [DEFAULT, DEFAULT])
  assert.deepEqual(calls, [])

  // 给了地址：宿主抓成 data URL 后换上
  const own = 'https://sso.example/avatar/1?l=1'
  answers.set(own, async () => ({ kind: 'image', dataUrl: PICTURE }))
  assert.deepEqual(await render([{ user: { id: 'u1', name: 'A', avatarUrl: own } }]), [PICTURE])
  assert.deepEqual(calls, [own])

  // 同一地址再挂一处直接命中缓存，不再抓
  assert.deepEqual(await render([{ user: { id: 'u1', name: 'A', avatarUrl: own } }, { user: { id: 'u2', name: 'B', avatarUrl: own } }]), [PICTURE, PICTURE])
  assert.deepEqual(calls, [own])

  // 抓不到（不是图片，或宿主报错）：留在默认头像
  const notImage = 'https://sso.example/avatar/2'
  const offline = 'https://sso.example/avatar/3'
  answers.set(notImage, async () => ({ kind: 'unavailable', reason: 'unsupported' }))
  answers.set(offline, async () => { throw new Error('offline') })
  assert.deepEqual(await render([{ user: { id: 'u2', name: 'B', avatarUrl: notImage } }, { user: { id: 'u3', name: 'C', avatarUrl: offline } }]), [DEFAULT, DEFAULT])
  assert.deepEqual(calls.slice(1), [notImage, offline])

  // 失败不缓存：下次挂载再试一次
  await render([])
  assert.deepEqual(await render([{ user: { id: 'u3', name: 'C', avatarUrl: offline } }]), [DEFAULT])
  assert.deepEqual(calls.slice(3), [offline], 'a failed fetch is retried on the next mount')
})

test('头像按各自服务器回退；切换、删除品牌及坏图不串用当前账号 Logo', { timeout: UI_TEST_TIMEOUT }, async t => {
  t.mock.timers.enable({ apis: ['Date'], now: 1_000_000 })
  const f = await fixture(t)
  await f.select(serverA)
  assert.deepEqual(await f.render([{}, { server: serverB }, { server: null }]), [brandA.logoDataUrl, brandB.logoDataUrl, DEFAULT])
  assert.deepEqual(f.brandingCalls, [serverA.url, serverB.url])
  assert.deepEqual(f.calls, [])
  await f.select(serverB)
  assert.deepEqual(f.sources(), [brandB.logoDataUrl, brandB.logoDataUrl, DEFAULT])
  await f.failImage(0)
  assert.deepEqual(f.sources(), [DEFAULT, brandB.logoDataUrl, DEFAULT], '品牌图片解码失败仍有内置图标')
  await f.select(null)
  assert.deepEqual(f.sources(), [DEFAULT, brandB.logoDataUrl, DEFAULT], '退出只清除跟随当前账号的头像')
  f.brands.set(serverB.url, { productName: 'B', workspaceName: 'Team B' })
  t.mock.timers.tick(60_000)
  await React.act(async () => { window.dispatchEvent(new window.Event('focus')) })
  assert.deepEqual(f.sources(), [DEFAULT, DEFAULT, DEFAULT], '删除服务器 Logo 后所有回退同步更新')
})

test('加载中显示品牌，旧头像晚到不能覆盖新用户；个人图片解码失败后回退并可重试', { timeout: UI_TEST_TIMEOUT }, async t => {
  const f = await fixture(t)
  await f.select(serverA)
  const old = 'https://sso.example/avatar/old'
  let finish!: (value: unknown) => void
  f.answers.set(old, () => new Promise(resolve => { finish = resolve }))
  assert.deepEqual(await f.render([{ user: { id: 'old', name: 'Old', avatarUrl: old } }]), [brandA.logoDataUrl])
  await f.render([{ user: { id: 'new', name: 'New' } }])
  await React.act(async () => { finish({ kind: 'image', dataUrl: PICTURE }) })
  assert.deepEqual(f.sources(), [brandA.logoDataUrl])

  const own = 'https://sso.example/avatar/new'
  const entry = { user: { id: 'new', name: 'New', avatarUrl: own } }
  f.answers.set(own, async () => ({ kind: 'image', dataUrl: PICTURE }))
  assert.deepEqual(await f.render([entry]), [PICTURE])
  await f.failImage()
  assert.deepEqual(f.sources(), [brandA.logoDataUrl])
  await f.render([])
  assert.deepEqual(await f.render([entry]), [PICTURE])
  assert.equal(f.calls.filter(url => url === own).length, 2, '解码失败清除缓存，再次挂载重试')
  const count = f.brandingCalls.length
  await f.render([])
  await f.render([{ ...entry, server: serverB }])
  assert.deepEqual(f.sources(), [PICTURE])
  assert.equal(f.brandingCalls.length, count, '有效的个人头像不额外查询服务器品牌')
})
