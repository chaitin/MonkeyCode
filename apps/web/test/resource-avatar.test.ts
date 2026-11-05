/**
 * [INPUT]: 真实 ResourceAvatar、响应版本、目录变化与 React DOM。
 * [OUTPUT]: 验证错版不显示或缓存、刷新重试、在途隔离和旧 runtime 兼容。
 * [POS]: 资源图片缓存回归；详情路径与目录路径分别控制，复现多设备更新。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
import { after, test, type TestContext } from 'node:test'
import assert from 'node:assert/strict'
import * as React from 'react'
import { create } from 'zustand'
import type { ResourceImage } from '@monkeyai/protocol'
import { createMarkdownDom } from './helpers/markdown-dom.ts'
import { createSourceLoader } from './helpers/load-source.ts'

const dom = createMarkdownDom()
const { createRoot } = await import('react-dom/client')
after(() => dom.close())
const oldPath = '/api/v1/experts/writer/avatar?v=old', newPath = '/api/v1/experts/writer/avatar?v=new'
const OLD = 'data:image/png;base64,b2xk', NEW = 'data:image/png;base64,bmV3'
const tick = () => new Promise(resolve => setImmediate(resolve))

async function fixture(t: TestContext, load: () => Promise<ResourceImage>) {
  const auth = create(() => ({ account: { user: { id: 'owner' }, server: { url: 'https://test.invalid' } } }))
  const settings = create(() => ({ config: { server: { experts: [{ id: 'writer', avatar_path: oldPath }] } }, getResourceImage: load }))
  const loader = createSourceLoader({ '@/entities/account/store': { useAuth: auth }, '@/features/settings/store': { useSettings: settings } })
  const { ResourceAvatar } = loader.load(loader.source('features/settings/ResourceAvatar.tsx'))
  const view = document.createElement('div'); document.body.append(view)
  const root = createRoot(view)
  const render = async (open = true) => React.act(async () => {
    root.render(open ? React.createElement(ResourceAvatar, { kind: 'expert', id: 'writer', path: newPath, fallback: React.createElement('span', null, 'fallback') }) : null)
    await tick()
  })
  t.after(async () => { await React.act(async () => root.unmount()); view.remove() })
  const refresh = async () => React.act(async () => {
    settings.setState({ config: { server: { experts: [{ id: 'writer', avatar_path: newPath }] } } }); await tick()
  })
  await render()
  return { view, render, refresh }
}

test('详情比目录新时拒绝旧图，目录刷新后读取新图并按实际版本缓存', async t => {
  let loads = 0
  const f = await fixture(t, async () => ++loads === 1 ? { path: oldPath, dataUrl: OLD } : { path: newPath, dataUrl: NEW })
  assert.equal(f.view.querySelector('img'), null)
  await f.refresh()
  assert.equal(f.view.querySelector('img')?.src, NEW)
  await f.render(false); await f.render()
  assert.equal(f.view.querySelector('img')?.src, NEW)
  assert.equal(loads, 2)
})

test('旧目录的在途响应不能阻止新目录重读或覆盖已显示的新图', async t => {
  let finish!: (image: ResourceImage) => void, loads = 0
  const f = await fixture(t, async () => ++loads === 1 ? new Promise(resolve => { finish = resolve }) : { path: newPath, dataUrl: NEW })
  await f.refresh()
  assert.equal(f.view.querySelector('img')?.src, NEW)
  await React.act(async () => { finish({ path: oldPath, dataUrl: OLD }); await tick() })
  assert.equal(f.view.querySelector('img')?.src, NEW)
  assert.equal(loads, 2)
})

test('旧 runtime 无路径响应仍显示，但不按新版路径长期缓存', async t => {
  let loads = 0
  const f = await fixture(t, async () => ({ dataUrl: ++loads === 1 ? OLD : NEW }))
  assert.equal(f.view.querySelector('img')?.src, OLD)
  await f.render(false); await f.render()
  assert.equal(f.view.querySelector('img')?.src, NEW)
  assert.equal(loads, 2)
})
