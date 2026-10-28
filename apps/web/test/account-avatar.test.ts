/**
 * [INPUT]: 依赖账号头像组件源码、React DOM 与只记录抓图请求的宿主替身。
 * [OUTPUT]: 验证账号头像经宿主抓成 data URL、按地址缓存，没地址或抓不到时显示默认头像。
 * [POS]: 账号实体头像展示的回归；不碰真实网络。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import * as React from 'react'
import { createMarkdownDom } from './helpers/markdown-dom.ts'
import { createSourceLoader } from './helpers/load-source.ts'
import { UI_TEST_TIMEOUT } from './helpers/timeouts.ts'

const DEFAULT = '/default-user-avatar.webp'
const PICTURE = 'data:image/png;base64,QUJD'

test('the account avatar comes through the host and falls back to the default picture', { timeout: UI_TEST_TIMEOUT }, async t => {
  const dom = createMarkdownDom()
  const { createRoot } = await import('react-dom/client')
  const calls: string[] = []
  const answers = new Map<string, () => Promise<unknown>>()
  const host = {
    fetchRemoteImage: async (url: string) => {
      calls.push(url)
      const answer = answers.get(url)
      if (!answer) throw new Error('unexpected avatar url ' + url)
      return answer()
    },
  }
  const loader = createSourceLoader({ '@/services/host': { host, windowTarget: () => null } })
  const { AccountAvatar } = loader.load(loader.source('entities/account/AccountAvatar.tsx'))
  const container = document.createElement('div')
  document.body.append(container)
  const root = createRoot(container)
  t.after(async () => {
    await React.act(async () => root.unmount())
    dom.close()
  })
  const render = async (users: unknown[]) => {
    await React.act(async () => {
      root.render(React.createElement('div', null, users.map((user, index) => React.createElement(AccountAvatar, { key: index, user, className: 'avatar' }))))
      await new Promise(resolve => setImmediate(resolve))
    })
    return Array.from(container.querySelectorAll('img.avatar'), img => img.getAttribute('src'))
  }

  // 服务端没给头像（或根本没登录）：直接是默认头像，不去问宿主
  assert.deepEqual(await render([{ id: 'u1', name: 'A' }, null]), [DEFAULT, DEFAULT])
  assert.deepEqual(calls, [])

  // 给了地址：宿主抓成 data URL 后换上
  const own = 'https://sso.example/avatar/1?l=1'
  answers.set(own, async () => ({ kind: 'image', dataUrl: PICTURE }))
  assert.deepEqual(await render([{ id: 'u1', name: 'A', avatarUrl: own }]), [PICTURE])
  assert.deepEqual(calls, [own])

  // 同一地址再挂一处直接命中缓存，不再抓
  assert.deepEqual(await render([{ id: 'u1', name: 'A', avatarUrl: own }, { id: 'u2', name: 'B', avatarUrl: own }]), [PICTURE, PICTURE])
  assert.deepEqual(calls, [own])

  // 抓不到（不是图片，或宿主报错）：留在默认头像
  const notImage = 'https://sso.example/avatar/2'
  const offline = 'https://sso.example/avatar/3'
  answers.set(notImage, async () => ({ kind: 'unavailable', reason: 'unsupported' }))
  answers.set(offline, async () => { throw new Error('offline') })
  assert.deepEqual(await render([{ id: 'u2', name: 'B', avatarUrl: notImage }, { id: 'u3', name: 'C', avatarUrl: offline }]), [DEFAULT, DEFAULT])
  assert.deepEqual(calls.slice(1), [notImage, offline])

  // 失败不缓存：下次挂载再试一次
  await render([])
  assert.deepEqual(await render([{ id: 'u3', name: 'C', avatarUrl: offline }]), [DEFAULT])
  assert.deepEqual(calls.slice(3), [offline], 'a failed fetch is retried on the next mount')
})
