/**
 * [INPUT]: 依赖品牌实体、侧栏品牌组件、可控宿主与 DOM 替身。
 * [OUTPUT]: 验证服务器隔离、请求合并、刷新重试、Logo 更新删除及解码失败回退，保留侧栏尺寸与名称兜底。
 * [POS]: 桌面品牌前端回归；用迟到响应覆盖切换账号的竞态。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
import { test, type TestContext } from 'node:test'
import assert from 'node:assert/strict'
import { createRequire } from 'node:module'
import * as React from 'react'
import type { Branding, ServerConfig } from '@monkeyai/host-bridge'
import { createMarkdownDom } from './helpers/markdown-dom.ts'
import { createSourceLoader, fakeTranslation } from './helpers/load-source.ts'

const serverA: ServerConfig = { kind: 'private', url: 'https://a.invalid' }
const serverB: ServerConfig = { kind: 'private', url: 'https://b.invalid' }
const brandA: Branding = { productName: '百智办公', workspaceName: '长亭科技', logoDataUrl: 'data:image/png;base64,brandA' }
const brandB: Branding = { productName: '另一产品', workspaceName: '另一团队', logoDataUrl: 'data:image/png;base64,brandB' }

function fixture(t: TestContext, language = 'zh-CN', acceptBrandOverride = true, id = 'default') {
  const dom = createMarkdownDom()
  const requests: { server: ServerConfig; resolve: (value: Branding | null) => void; reject: (error: Error) => void }[] = []
  const loader = createSourceLoader({
    '@/entities/branding/oem': { oemBrand: () => ({ id, acceptBrandOverride }) },
    'react-i18next': fakeTranslation(language),
    '@/services/host': { host: { getBranding: (server: ServerConfig) => new Promise<Branding | null>((resolve, reject) => requests.push({ server, resolve, reject })) } },
    '@monkeyai/ui/components/sidebar': {
      useSidebar: () => ({ open: true, isMobile: false, toggleSidebar() {} }),
      SidebarHeader: ({ children, ...props }: React.HTMLAttributes<HTMLElement>) => React.createElement('header', props, children),
      SidebarTrigger: () => React.createElement('button', null, 'sidebar'),
    },
  })
  const { useAuth } = loader.load(loader.source('entities/account/store.ts'))
  const { useBranding, useBrandingTitle } = loader.load(loader.source('entities/branding/useBranding.ts'))
  const { useBrandingStore } = loader.load(loader.source('entities/branding/store.ts'))
  const { SidebarBrand } = loader.load(loader.source('app/shell/SidebarBrand.tsx'))
  const { BrandLogo } = loader.load(loader.source('entities/branding/BrandLogo.tsx'))
  const { createRoot } = createRequire(import.meta.url)('react-dom/client')
  const container = document.body.appendChild(document.createElement('div'))
  const root = createRoot(container)
  function Probe({ server, debounce = 0 }: { server?: ServerConfig | null; debounce?: number }) {
    const branding: Branding = useBranding(server, debounce)
    useBrandingTitle(branding)
    return React.createElement('p', null, `${branding.productName}/${branding.workspaceName}`)
  }
  t.after(async () => { await React.act(async () => root.unmount()); dom.close() })
  return {
    requests, useBrandingStore, useAuth,
    header: () => container.querySelector('header')!,
    logo: () => container.querySelector('img')!,
    text: () => container.textContent ?? '',
    async select(server: ServerConfig | null) {
      await React.act(async () => { useAuth.setState({ account: server ? { id: server.url, server } : null }) })
    },
    async render(server?: ServerConfig | null, debounce = 0) {
      await React.act(async () => root.render(React.createElement(Probe, { server, debounce })))
    },
    async renderSidebar() {
      await React.act(async () => root.render(React.createElement(React.Fragment, null, React.createElement(SidebarBrand, { compact: false }), React.createElement(Probe))))
    },
    async renderLogo(branding?: Branding) {
      await React.act(async () => root.render(React.createElement(BrandLogo, { branding, alt: '' })))
    },
  }
}

test('定制版始终保留随包图标，服务器图片和悬停均不替换它', async t => {
  const f = fixture(t, 'zh-CN', true, 'chaitin-tavern')
  await f.renderLogo(brandA)
  assert.equal(f.logo().getAttribute('src'), '/logo.png') // 测试加载器的静态导入；生产由 Vite 指向客户文件
  await React.act(async () => { f.logo().dispatchEvent(new window.MouseEvent('mouseover', { bubbles: true })) })
  assert.equal(f.logo().getAttribute('src'), '/logo.png')
})

test('关闭覆盖时忽略已缓存的名称与图片，也不发起请求', async t => {
  const f = fixture(t, 'zh-CN', false)
  f.useBrandingStore.setState({ byServer: { [serverA.url]: brandB } })
  await f.select(serverA)
  await f.renderSidebar()
  assert.equal(document.title, '百智办公')
  assert.equal(f.logo().getAttribute('src'), '/logo.png')
  await f.renderLogo(brandB)
  assert.equal(f.logo().getAttribute('src'), '/logo.png')
  assert.equal(f.requests.length, 0)
})

test('侧栏显示当前团队，图标与双行文字使用一致高度', async t => {
  const f = fixture(t)
  await f.select(serverA)
  await f.renderSidebar()
  await React.act(async () => f.requests[0]!.resolve(brandA))
  assert.ok(f.header().textContent?.includes('百智办公'))
  assert.ok(f.header().textContent?.includes('长亭科技'))
  assert.match(f.header().querySelector('img')!.className, /size-8/)
  assert.equal(f.logo().getAttribute('src'), brandA.logoDataUrl)
  assert.equal(f.logo().style.objectFit, 'contain')
  const lines = f.header().querySelectorAll('header > span > span')
  assert.match(lines[0]!.className, /leading-5/)
  assert.match(lines[1]!.className, /leading-4/)
})

test('Logo 默认读取当前服务器；显式品牌与空品牌不泄漏当前账号的图片或请求', async t => {
  const f = fixture(t)
  await f.select(serverA)
  await f.renderLogo(brandB)
  assert.equal(f.logo().getAttribute('src'), brandB.logoDataUrl)
  assert.equal(f.requests.length, 0, '登录页显式选择品牌时不探测已登录服务器')
  await f.renderLogo({ productName: '默认', workspaceName: '' })
  assert.equal(f.logo().getAttribute('src'), '/logo.png')
  assert.equal(f.requests.length, 0)
  await f.renderLogo()
  assert.equal(f.requests.length, 1)
  await React.act(async () => f.requests[0]!.resolve(brandA))
  assert.equal(f.logo().getAttribute('src'), brandA.logoDataUrl)
})

test('服务器未提供团队名时只显示产品名', async t => {
  const f = fixture(t)
  await f.select(serverA)
  await f.renderSidebar()
  await React.act(async () => f.requests[0]!.resolve({ productName: '百智办公', workspaceName: '' }))
  const lines = f.header().querySelectorAll('header > span > span')
  assert.equal(lines.length, 1)
  assert.equal(lines[0]!.textContent, '百智办公')
})

test('侧栏产品与团队同步窗口标题；多个组件合并一次读取', async t => {
  const f = fixture(t)
  await f.select(serverA)
  await f.renderSidebar()
  assert.equal(f.requests.length, 1)
  assert.equal(document.title, '百智办公', '中文界面没拿到服务器品牌时显示中文名')
  await React.act(async () => f.requests[0]!.resolve(brandA))
  assert.ok(f.header().textContent?.includes('百智办公'))
  assert.ok(f.header().textContent?.includes('长亭科技'))
  assert.equal(document.title, '百智办公 · 长亭科技')
})

test('切换服务器立即回退；旧请求晚到不覆盖新团队，退出清除展示', async t => {
  const f = fixture(t)
  await f.select(serverA)
  await f.renderSidebar()
  await f.select(serverB)
  assert.equal(document.title, '百智办公')
  assert.equal(f.logo().getAttribute('src'), '/logo.png')
  assert.equal(f.requests.length, 2)
  await React.act(async () => f.requests[1]!.resolve(brandB))
  await React.act(async () => f.requests[0]!.resolve(brandA))
  assert.equal(document.title, '另一产品 · 另一团队')
  assert.equal(f.logo().getAttribute('src'), brandB.logoDataUrl)
  assert.ok(f.header().textContent?.includes('另一团队'))
  assert.ok(!f.header().textContent?.includes('长亭科技'))
  await f.select(serverA)
  assert.equal(document.title, '百智办公 · 长亭科技')
  assert.equal(f.logo().getAttribute('src'), brandA.logoDataUrl)
  assert.equal(f.requests.length, 2, '同服务器缓存仍可复用')
  await f.select(null)
  assert.equal(document.title, '百智办公')
  assert.equal(f.logo().getAttribute('src'), '/logo.png')
  assert.ok(!f.header().textContent?.includes('长亭科技'))
})

test('登录地址输入防抖，清空地址不沿用已有账号的品牌', async t => {
  t.mock.timers.enable({ apis: ['setTimeout'] })
  const f = fixture(t)
  await f.select(serverA)
  await f.render(serverA, 300)
  await f.render(serverB, 300)
  assert.equal(f.requests.length, 0)
  await React.act(async () => t.mock.timers.tick(300))
  assert.deepEqual(f.requests.map(request => request.server.url), [serverB.url])
  await React.act(async () => f.requests[0]!.resolve(brandB))
  await f.render(null, 300)
  assert.equal(document.title, '百智办公')
  assert.equal(f.text(), '百智办公/')
})

test('重新聚焦刷新品牌，失败保留同服务器缓存且不阻塞界面', async t => {
  t.mock.timers.enable({ apis: ['Date'], now: 1_000_000 })
  const f = fixture(t)
  await f.render(serverA)
  await React.act(async () => f.requests[0]!.resolve(brandA))
  const focus = () => window.dispatchEvent(new window.Event('focus'))
  await React.act(async () => { focus() })
  assert.equal(f.requests.length, 1)
  t.mock.timers.tick(60_000)
  await React.act(async () => { focus() })
  assert.equal(f.requests.length, 2)
  await React.act(async () => f.requests[1]!.reject(new Error('offline')))
  assert.equal(document.title, '百智办公 · 长亭科技')
  t.mock.timers.tick(60_000)
  await React.act(async () => { focus() })
  await React.act(async () => f.requests[2]!.resolve({ productName: '新产品', workspaceName: '' }))
  assert.equal(document.title, '新产品')
})

for (const failure of ['null', 'error'] as const) {
  test(`首次读取失败（${failure}）后立即重新聚焦可以恢复品牌`, async t => {
    const f = fixture(t)
    await f.render(serverA)
    await React.act(async () => {
      if (failure === 'null') f.requests[0]!.resolve(null)
      else f.requests[0]!.reject(new Error('offline'))
    })
    assert.equal(document.title, '百智办公')
    await React.act(async () => { window.dispatchEvent(new window.Event('focus')) })
    assert.equal(f.requests.length, 2, '失败不能被当作新鲜品牌，阻止立即重试')
    await React.act(async () => f.requests[1]!.resolve(brandA))
    assert.equal(document.title, '百智办公 · 长亭科技')
  })
}

test('网络恢复时，保持前台的窗口也重试品牌查询', async t => {
  const f = fixture(t)
  await f.render(serverA)
  await React.act(async () => f.requests[0]!.resolve(null))
  await React.act(async () => { window.dispatchEvent(new window.Event('online')) })
  assert.equal(f.requests.length, 2)
  await React.act(async () => f.requests[1]!.resolve(brandA))
  assert.equal(document.title, '百智办公 · 长亭科技')
})

test('远端中文默认产品名按界面语言回落，定制团队名照常显示', async t => {
  const f = fixture(t, 'en-US')
  await f.render(null)
  assert.equal(document.title, 'MonkeyAI')
  assert.equal(f.text(), 'MonkeyAI/')
  await f.render(serverA)
  await React.act(async () => f.requests[0]!.resolve(brandA))
  assert.equal(document.title, 'MonkeyAI · 长亭科技')
})

test('内置默认名称忽略首尾空白和大小写，独立保留服务端 Logo', async t => {
  const f = fixture(t)
  await f.select(serverA)
  await f.renderSidebar()
  await React.act(async () => f.requests[0]!.resolve({ ...brandA, productName: ' MONKEYai ', workspaceName: ' monkey AI ' }))
  assert.equal(document.title, '百智办公')
  assert.equal(f.logo().getAttribute('src'), brandA.logoDataUrl)
})

test('服务器产品名留空时按界面语言补名字，团队名和 Logo 照常显示', async t => {
  const f = fixture(t)
  await f.select(serverA)
  await f.renderSidebar()
  await React.act(async () => f.requests[0]!.resolve({ ...brandA, productName: '' }))
  assert.equal(document.title, '百智办公 · 长亭科技')
  assert.equal(f.logo().getAttribute('src'), brandA.logoDataUrl)
})

test('自定义 Logo 悬停不变脸；解码失败回退，更新图片恢复，删除图片清除', async t => {
  t.mock.timers.enable({ apis: ['Date'], now: 1_000_000 })
  const f = fixture(t)
  await f.select(serverA)
  await f.renderSidebar()
  await React.act(async () => f.requests[0]!.resolve(brandA))
  await React.act(async () => { f.logo().dispatchEvent(new window.MouseEvent('mouseover', { bubbles: true })) })
  assert.equal(f.logo().getAttribute('src'), brandA.logoDataUrl)
  await React.act(async () => { f.logo().dispatchEvent(new window.MouseEvent('mouseout', { bubbles: true })) })
  await React.act(async () => { f.logo().dispatchEvent(new window.Event('error')) })
  assert.equal(f.logo().getAttribute('src'), '/logo.png')
  assert.ok(f.header().textContent?.includes('长亭科技'))
  t.mock.timers.tick(60_000)
  await React.act(async () => { window.dispatchEvent(new window.Event('focus')) })
  await React.act(async () => f.requests[1]!.resolve({ ...brandA, logoDataUrl: brandB.logoDataUrl }))
  assert.equal(f.logo().getAttribute('src'), brandB.logoDataUrl)
  t.mock.timers.tick(60_000)
  await React.act(async () => { window.dispatchEvent(new window.Event('focus')) })
  await React.act(async () => f.requests[2]!.resolve({ productName: brandA.productName, workspaceName: brandA.workspaceName }))
  assert.equal(f.logo().getAttribute('src'), '/logo.png')
  await React.act(async () => { f.logo().dispatchEvent(new window.MouseEvent('mouseover', { bubbles: true })) })
  assert.equal(f.logo().getAttribute('src'), '/logo-wink.png')
})
