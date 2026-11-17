/**
 * [INPUT]: 依赖真实知识库图标、账号客户端、共享图片缓存与隔离 React DOM。
 * [OUTPUT]: 验证账号取图、缺省与失败回退、刷新重试、更新和移除、切账号及在途版本隔离。
 * [POS]: 知识库图标展示回归；只替换账号传输，不建立执行设备连接。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
import { after, test, type TestContext } from 'node:test'
import assert from 'node:assert/strict'
import * as React from 'react'
import { create } from 'zustand'
import { LibraryIcon } from '@hugeicons/core-free-icons'
import type { KnowledgeBase, ResourceImage } from '@monkeyai/protocol'
import { createMarkdownDom } from './helpers/markdown-dom.ts'
import { createSourceLoader } from './helpers/load-source.ts'

const dom = createMarkdownDom()
const { createRoot } = await import('react-dom/client')
after(() => dom.close())
const path = '/api/v1/kb/library/avatar?v=first', nextPath = '/api/v1/kb/library/avatar?v=second'
const FIRST = 'data:image/png;base64,Zmlyc3Q=', SECOND = 'data:image/png;base64,c2Vjb25k'
const tick = () => new Promise(resolve => setImmediate(resolve))
type IconBase = Pick<KnowledgeBase, 'id' | 'avatar_path'>

function fixture(t: TestContext, read: (scope: { userId: string; serverUrl: string; id: string }) => Promise<ResourceImage>) {
  const auth = create(() => ({ account: { user: { id: 'owner' }, server: { url: 'https://first.invalid' } } }))
  const loader = createSourceLoader({
    '@hugeicons/core-free-icons': { LibraryIcon },
    '@/entities/account/store': { useAuth: auth },
    './account': { requestAccount: (method: string, params: Parameters<typeof read>[0]) => {
      assert.equal(method, '_monkeyai/kb/image')
      assert.equal(params.id, 'library')
      return read(params)
    } },
  })
  const { KnowledgeBaseIcon } = loader.load(loader.source('features/settings/KnowledgeBaseIcon.tsx'))
  const view = document.createElement('div'); document.body.append(view)
  const root = createRoot(view)
  const render = async (kb: IconBase | null) => React.act(async () => {
    root.render(kb ? React.createElement(KnowledgeBaseIcon, { kb }) : null)
    await tick()
  })
  t.after(async () => { await React.act(async () => root.unmount()); view.remove() })
  return { auth, view, render }
}

test('知识库图标经账号读取和缓存，更新路径换图，移除或缺省恢复默认', async t => {
  let loads = 0
  const f = fixture(t, async scope => {
    assert.equal(scope.userId, 'owner'); assert.equal(scope.serverUrl, 'https://first.invalid')
    return ++loads === 1 ? { path, dataUrl: FIRST } : { path: nextPath, dataUrl: SECOND }
  })
  for (const avatar_path of [undefined, null, '']) {
    await f.render({ id: 'library', avatar_path })
    assert.ok(f.view.querySelector('svg'))
  }
  assert.equal(loads, 0)
  await f.render({ id: 'library', avatar_path: path })
  assert.equal(f.view.querySelector('img')?.src, FIRST)
  assert.equal(f.view.querySelector('img')?.alt, '')
  await f.render(null)
  await f.render({ id: 'library', avatar_path: path })
  assert.equal(loads, 1)
  await f.render({ id: 'library', avatar_path: nextPath })
  assert.equal(f.view.querySelector('img')?.src, SECOND)
  assert.equal(loads, 2)
  await f.render({ id: 'library' })
  assert.equal(f.view.querySelector('img'), null)
  assert.ok(f.view.querySelector('svg'))
})

test('旧账号的在途图标不能覆盖新账号，同一路径也重新读取', async t => {
  let finish!: (image: ResourceImage) => void
  const users: string[] = []
  const f = fixture(t, async scope => {
    users.push(scope.userId)
    return scope.userId === 'owner' ? new Promise(resolve => { finish = resolve }) : { path, dataUrl: SECOND }
  })
  await f.render({ id: 'library', avatar_path: path })
  assert.ok(f.view.querySelector('svg'))
  await React.act(async () => { f.auth.setState({ account: { user: { id: 'other' }, server: { url: 'https://second.invalid' } } }); await tick() })
  assert.equal(f.view.querySelector('img')?.src, SECOND)
  await React.act(async () => { finish({ path, dataUrl: FIRST }); await tick() })
  assert.equal(f.view.querySelector('img')?.src, SECOND)
  assert.deepEqual(users, ['owner', 'other'])
})

test('旧版本的在途图标不覆盖新图，错版与加载失败保持默认图标', async t => {
  let finish!: (image: ResourceImage) => void, loads = 0
  const f = fixture(t, async () => {
    loads++
    if (loads === 1) return new Promise(resolve => { finish = resolve })
    if (loads === 2) return { path: nextPath, dataUrl: SECOND }
    if (loads === 3) return { path: nextPath, dataUrl: FIRST }
    throw new Error('resource_image_unavailable')
  })
  await f.render({ id: 'library', avatar_path: path })
  await f.render({ id: 'library', avatar_path: nextPath })
  assert.equal(f.view.querySelector('img')?.src, SECOND)
  await React.act(async () => { finish({ path, dataUrl: FIRST }); await tick() })
  assert.equal(f.view.querySelector('img')?.src, SECOND)
  for (const avatar_path of ['/avatar?v=mismatched', '/avatar?v=unavailable']) {
    await f.render({ id: 'library', avatar_path })
    assert.equal(f.view.querySelector('img'), null)
    assert.ok(f.view.querySelector('svg'))
  }
})

test('取图失败后刷新知识库即重试，同版本成功图片继续复用缓存', async t => {
  let loads = 0
  const f = fixture(t, async () => {
    if (++loads === 1) throw new Error('network_error')
    return { path, dataUrl: FIRST }
  })
  const kb = { id: 'library', avatar_path: path }
  await f.render(kb)
  assert.ok(f.view.querySelector('svg'))
  await f.render(kb)
  assert.equal(loads, 1)
  await f.render({ ...kb })
  assert.equal(f.view.querySelector('img')?.src, FIRST)
  assert.equal(loads, 2)
  await f.render({ ...kb })
  assert.equal(f.view.querySelector('img')?.src, FIRST)
  assert.equal(loads, 2)
})

test('图片解码失败恢复默认图标，刷新知识库即可重试', async t => {
  let loads = 0
  const f = fixture(t, async () => { loads++; return { path, dataUrl: FIRST } })
  await f.render({ id: 'library', avatar_path: path })
  await React.act(async () => { f.view.querySelector('img')!.dispatchEvent(new window.Event('error')); await tick() })
  assert.equal(f.view.querySelector('img'), null)
  assert.ok(f.view.querySelector('svg'))
  await f.render({ id: 'library', avatar_path: path })
  assert.equal(f.view.querySelector('img')?.src, FIRST)
  assert.equal(loads, 2)
})
