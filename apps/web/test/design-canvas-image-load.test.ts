/**
 * [INPUT]: 依赖真实画布、文件协调器、隔离 DOM 与可控 ACP 和文件读取。
 * [OUTPUT]: 验证跨语言重载同一文件、引用素材错误、超限文件回退、远程正文分流和节点编辑状态。
 * [POS]: 画布资源消费回归；远程大图不得进入 ACP 消息通道。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
import { before, test, type TestContext } from 'node:test'
import { randomUUID } from 'node:crypto'
import type { ClientContext } from '@agentclientprotocol/sdk'
import type { HostFiles } from '@monkeyai/host-bridge'
import type { CanvasNode, ImageCanvasNode } from '@monkeyai/protocol'
import type { downloadCanvasImage } from '../src/features/design-canvas/download-image.ts'
import assert from 'node:assert/strict'
import { createRequire } from 'node:module'
import { readFileSync } from 'node:fs'
import * as React from 'react'
import { createMarkdownDom } from './helpers/markdown-dom.ts'
import { createSourceLoader, initTestI18n } from './helpers/load-source.ts'
import { COMPOSER_HEIGHT, CANVAS_EDGE, composerMaxHeight, editorViewportInsets } from '../src/features/design-canvas/composer-geometry.ts'
import { fitSessionView, fitWebPageView } from '../src/features/design-canvas/navigation-geometry.ts'

before(async () => { await initTestI18n('zh-CN') })

const poster: ImageCanvasNode = { id: 'poster', type: 'image', title: '合成海报', source: 'assets/images/composite.png', x: 0, y: 0, width: 1080, height: 1440, zIndex: 1 }

async function fixture(t: TestContext, node: CanvasNode | CanvasNode[] | null = poster, request?: (method: string, args: { path?: string }) => Promise<unknown>, download: typeof downloadCanvasImage = async () => {}, viewport?: { width: number; height: number }, realHtmlEditor = false, remotePreview?: HostFiles['preview']) {
  const dom = createMarkdownDom()
  const previousParser = Object.getOwnPropertyDescriptor(globalThis, 'DOMParser')
  if (realHtmlEditor) Object.defineProperty(globalThis, 'DOMParser', { configurable: true, value: window.DOMParser })
  const { createRoot } = createRequire(import.meta.url)('react-dom/client')
  const requests: Array<[string, { path?: string }]> = []
  const connections = new Set<(connected: boolean) => void>()
  let navigationProps: any
  if (viewport) Object.defineProperties(window.HTMLElement.prototype, {
    clientWidth: { configurable: true, get() { return (this as HTMLElement).classList.contains('design-canvas-viewport') ? viewport.width : 0 } },
    clientHeight: { configurable: true, get() { return (this as HTMLElement).classList.contains('design-canvas-viewport') ? viewport.height : 0 } },
  })
  const state: any = {
    documents: node === null ? {} : { s: { nodes: Array.isArray(node) ? node : [node], updatedAt: 1 } },
    loading: {}, processing: {}, errors: {}, splitting: {}, selected: { s: { nodeIds: [], focusedNodeId: undefined } },
    load: async () => {}, apply: async () => {}, importImage: async () => {}, media: async () => {}, undo: async () => {}, redo: async () => {}, select: () => {},
  }
  const useDesignCanvas = Object.assign((selector: (value: any) => unknown) => selector(state), { getState: () => state })
  const wrapper = ({ children }: any) => React.createElement('div', null, children)
  const button = ({ children, onClick, disabled, ...rest }: any) => React.createElement('button', { onClick, disabled, 'aria-label': rest['aria-label'] }, children)
  const target = { serverId: randomUUID(), userId: randomUUID(), machineId: randomUUID(), transport: 'relay' as const, name: '执行设备' }
  const agent = { request: async (method: string, args: { path?: string }) => {
    requests.push([method, args])
    if (remotePreview) {
      assert.equal(method, '_monkeyai/workspace/link', '远程图片正文不能走 ACP workspace/read')
      const ref = { serverId: target.serverId, userId: target.userId, machineId: target.machineId, sessionId: 's', path: args.path! }
      const claims = { type: 'monkeyai.file-grant.v1', version: 1, authorization: { server_id: ref.serverId, owner_user_id: ref.userId, machine_id: ref.machineId }, session_id: ref.sessionId, path: ref.path, purpose: 'resource' }
      const grant = `fg1.${Buffer.from(JSON.stringify(claims)).toString('base64url')}.${'a'.repeat(86)}`
      return { fileRef: ref, url: `https://files.test/endpoints/${ref.machineId}/files/${grant}/${ref.path}`, expires_at: '2026-11-16T00:05:00Z', expires_in: 299 }
    }
    if (request) return request(method, args)
    if (method === '_monkeyai/workspace/link') return { url: 'http://127.0.0.1/files/poster.png' }
    return { path: args.path, kind: 'unavailable', reason: 'too_large' }
  } } as unknown as ClientContext
  const fileLoader = createSourceLoader({ '@/services/host': { host: {} } })
  const { ClientFiles } = fileLoader.load(fileLoader.source('services/acp/files.ts')) as typeof import('../src/services/acp/files.ts')
  const clientFiles = new ClientFiles({ preview: remotePreview } as HostFiles)
  if (remotePreview) clientFiles.attach(agent, { target, httpBase: `https://control.test/api/v1/endpoints/${target.machineId}/proxy/`, filesOrigin: 'https://files.test', token: 'test' }, { version: 1, scope: 'file', purposes: ['resource', 'download'] })
  t.after(() => clientFiles.detach())
  const loader = createSourceLoader({
    '@/entities/design-canvas/store': { useDesignCanvas },
    './ImageTools': { ImagePromptComposer: () => null },
    '@/services/acp': { connect: async () => agent, onConnection: (listener: (connected: boolean) => void) => { connections.add(listener); return () => connections.delete(listener) } },
    '@/services/acp/files': { clientFiles },
    '@/shared/notify-error': { notifyError: () => {} },
    'sonner': { toast: { success: () => {}, error: () => {} } },
    './CanvasNavigation': { CanvasNavigation: (props: any) => { navigationProps = props; return null } },
    './CropSelection': { CropSelection: () => null },
    './CanvasHelpMenu': { CanvasHelpMenu: () => null },
    ...(realHtmlEditor ? { '@/services/design': { designCall: async () => ({}), DESIGN_MEDIA_TIMEOUT_MS: 600_000 } } : { './HtmlElementEditor': { HtmlElementEditor: () => null, installBundledFonts: () => {} } }),
    './download-image': { canDownloadSvg: () => false, downloadCanvasImage: download },
    './audio-extraction': { extractAudioFromVideo: async () => { throw new Error('not used') } },
    '@hugeicons/react': { HugeiconsIcon: () => null },
    '@hugeicons/core-free-icons': {},
    '@monkeyai/ui/components/dropdown-menu': { DropdownMenu: wrapper, DropdownMenuTrigger: button, DropdownMenuContent: wrapper, DropdownMenuRadioGroup: wrapper, DropdownMenuRadioItem: wrapper, DropdownMenuItem: button, DropdownMenuSeparator: () => null },
  })
  const { DesignCanvas } = loader.load(loader.source('features/design-canvas/DesignCanvas.tsx'))
  const container = document.createElement('div')
  document.body.append(container)
  const root = createRoot(container)
  t.after(async () => {
    await React.act(async () => root.unmount())
    if (realHtmlEditor) {
      if (previousParser) Object.defineProperty(globalThis, 'DOMParser', previousParser)
      else Reflect.deleteProperty(globalThis, 'DOMParser')
    }
    dom.close()
  })
  const render = async (agentRunning = false, designType: string | null = 'image') => React.act(async () => root.render(React.createElement(DesignCanvas, { sessionId: 's', designPath: '.monkeyai/design/s', designType: designType ?? undefined, agentRunning, onPreview: () => {} })))
  await render()
  return { container, requests, state, render, navigation: () => navigationProps, reconnect: () => { for (const listener of connections) listener(true) } }
}

test('remote generated images larger than the ACP frame budget use the existing file channel', async t => {
  const imageUrl = `data:image/png;base64,${'A'.repeat(2 * 1024 * 1024)}`
  let reads = 0
  const f = await fixture(t, poster, undefined, undefined, undefined, false, async link => {
    reads++
    assert.match(link.url, /^https:\/\/control\.test\/api\/v1\/endpoints\//)
    return { path: link.fileRef.path, kind: 'image', imageUrl }
  })
  await React.act(async () => { await new Promise(resolve => setTimeout(resolve, 500)) })
  assert.equal(reads, 1)
  assert.equal(f.container.querySelector('img')?.getAttribute('src'), imageUrl)
  assert.doesNotMatch(f.container.textContent ?? '', /图片加载失败/)
  assert.deepEqual(f.requests.map(([method]) => method), ['_monkeyai/workspace/link'])
})

test('a failed remote image reloads after reconnect even when the canvas revision is unchanged', async t => {
  let disconnected = true
  const f = await fixture(t, poster, undefined, undefined, undefined, false, async link => {
    if (disconnected) throw new Error('ACP connection closed')
    return { path: link.fileRef.path, kind: 'image', imageUrl: 'data:image/png;base64,AA==' }
  })
  await React.act(async () => { await new Promise(resolve => setTimeout(resolve, 500)) })
  assert.match(f.container.textContent ?? '', /ACP connection closed/)
  disconnected = false
  await React.act(async () => f.reconnect())
  assert.equal(f.container.querySelector('img')?.getAttribute('src'), 'data:image/png;base64,AA==')
  assert.doesNotMatch(f.container.textContent ?? '', /图片加载失败/)
  assert.equal(f.state.documents.s.updatedAt, 1)
})

test('uncommitted Logo artifacts keep the generation animation between tool calls and stop it on interruption', async t => {
  const page: CanvasNode = { id: 'concepts', type: 'html', title: 'Logo 概念板', entry: 'artifacts/concepts/index.html', draft: true, x: 0, y: 0, width: 1200, height: 1040, zIndex: 0 }
  const f = await fixture(t, page, async (_method, args) => ({ path: args.path, kind: 'unavailable', reason: 'missing' }))
  await f.render(true, null)
  await React.act(async () => { await new Promise(resolve => setTimeout(resolve, 550)) })
  const thinking = () => f.container.querySelector('[data-slot="image-generation"]')
  assert.equal(thinking()?.querySelector('[aria-live]')?.textContent, '产物生成中')
  assert.equal(thinking()?.getAttribute('data-state'), 'generating')
  assert.equal(f.container.querySelector('[role="alert"]'), null)
  assert.deepEqual(f.requests, [], '未提交产物不应读取尚未写入的 HTML，动效不依赖某个工具正在运行')
  await f.render(false, null)
  assert.equal(thinking(), null, '停止或失败后不能继续伪装生成中')
  assert.match(f.container.textContent ?? '', /产物尚未完成/)
  assert.equal(f.container.querySelector('[role="alert"]'), null)
  await f.render(true, null)
  assert.equal(thinking()?.querySelector('[aria-live]')?.textContent, '产物生成中', '继续制作时恢复同一容器的动效')
})

test('committing an HTML artifact immediately replaces its animation without waiting for the agent to finish', async t => {
  const draft: CanvasNode = { id: 'concepts', type: 'html', entry: 'artifacts/concepts/index.html', draft: true, x: 0, y: 0, width: 1200, height: 1040, zIndex: 0 }
  const f = await fixture(t, draft, async (_method, args) => ({ path: args.path, kind: 'html', content: '<main>Logo concepts</main>' }))
  await f.render(true, null)
  assert.equal(f.container.querySelector('[data-slot="image-generation"] [aria-live]')?.textContent, '产物生成中')
  f.state.documents.s = { nodes: [{ ...draft, draft: false }], updatedAt: 2 }
  await f.render(true, null)
  assert.equal(f.container.querySelector('[data-slot="image-generation"]'), null)
  assert.match(f.container.querySelector('iframe')?.getAttribute('srcdoc') ?? '', /Logo concepts/)
  assert.equal(f.requests.length, 1)
})

test('running agents do not hide missing committed HTML or animate user-created empty containers', async t => {
  const page: CanvasNode = { id: 'done', type: 'html', entry: 'artifacts/done/index.html', draft: false, x: 0, y: 0, width: 1200, height: 1040, zIndex: 0 }
  const empty: CanvasNode = { ...page, id: 'empty', entry: 'artifacts/empty/index.html', empty: true, draft: undefined, x: 1300 }
  const f = await fixture(t, [page, empty], async (_method, args) => args.path?.includes('/empty/')
    ? { path: args.path, kind: 'html', content: '<!-- monkeyai-empty-container -->' }
    : { path: args.path, kind: 'unavailable', reason: 'missing' })
  await f.render(true, null)
  await React.act(async () => { await new Promise(resolve => setTimeout(resolve, 550)) })
  assert.match(f.container.querySelector('[data-canvas-node="done"] [role="alert"]')?.textContent ?? '', /内容加载失败.*missing/)
  assert.match(f.container.querySelector('[data-canvas-node="empty"]')?.textContent ?? '', /空白 HTML 容器/)
  assert.equal(f.container.querySelector('[data-slot="image-generation"]'), null)
})

test('HTML canvas nodes resolve oversized embedded images through protected links', async t => {
  const page: CanvasNode = { id: 'page', type: 'html', entry: 'artifacts/page/index.html', x: 0, y: 0, width: 1440, height: 900, zIndex: 0 }
  const protectedUrl = 'http://127.0.0.1:3210/files/session.signature/assets/large.png'
  const f = await fixture(t, page, async (method, args) => {
    if (method === '_monkeyai/workspace/link') return { url: protectedUrl }
    if (args.path?.endsWith('.png')) return { kind: 'unavailable', reason: 'too_large' }
    return { kind: 'html', content: '<html><body><img src="assets/large.png"></body></html>' }
  })
  const content = f.container.querySelector('iframe')?.getAttribute('srcdoc')
  assert.ok(content?.includes(protectedUrl))
  assert.match(content!, /http:\/\/127\.0\.0\.1:\*\/files\//)
  assert.deepEqual(f.requests.filter(([method]) => method === '_monkeyai/workspace/link'), [['_monkeyai/workspace/link', { sessionId: 's', path: '.monkeyai/design/s/artifacts/page/assets/large.png' }]])
  assert.doesNotMatch(f.container.textContent ?? '', /内容加载失败/)
})

test('HTML canvas nodes report the missing referenced image instead of a missing HTML file', async t => {
  const page: CanvasNode = { id: 'page', type: 'html', entry: 'artifacts/page/index.html', x: 0, y: 0, width: 1440, height: 900, zIndex: 0 }
  const f = await fixture(t, page, async (_method, args) => args.path?.endsWith('.png')
    ? { path: args.path, kind: 'unavailable', reason: 'missing' }
    : { path: args.path, kind: 'html', content: '<img src="assets/missing.png">' })
  const alert = f.container.querySelector('[role="alert"]')?.textContent ?? ''
  assert.match(alert, /图片资源不可用（missing）/)
  assert.ok(alert.includes('.monkeyai/design/s/artifacts/page/assets/missing.png'))
  assert.doesNotMatch(alert, /生成文件不存在或读取失败/)
  assert.equal(f.container.querySelector('iframe'), null)
})

test('HTML canvas asset failures retain their underlying request error and recover on reload', async t => {
  const i18n = await initTestI18n('zh-CN', 'ja-JP', 'ar')
  t.after(async () => { await i18n.changeLanguage('zh-CN') })
  const page: CanvasNode = { id: 'page', type: 'html', entry: 'artifacts/page/index.html', x: 0, y: 0, width: 1440, height: 900, zIndex: 0 }
  let fail = true
  const f = await fixture(t, page, async (_method, args) => {
    if (args.path?.endsWith('.png')) {
      if (fail) throw { message: 'Invalid params', data: { reason: 'workspace_missing' } }
      return { path: args.path, kind: 'image', imageUrl: 'data:image/png;base64,aGVsbG8=' }
    }
    return { path: args.path, kind: 'html', content: '<img src="assets/شعار-京都.png">' }
  })
  const alert = f.container.querySelector('[role="alert"]')?.textContent ?? ''
  assert.match(alert, /图片资源读取失败/)
  assert.match(alert, /workspace_missing/)
  assert.ok(alert.includes('.monkeyai/design/s/artifacts/page/assets/شعار-京都.png'))
  assert.doesNotMatch(alert, /Invalid params|生成文件不存在或读取失败/)
  const version = f.state.documents.s.updatedAt
  const retry = [...f.container.querySelectorAll('button')].find(button => button.textContent === '重新加载')!
  assert.ok(retry)
  retry.focus()
  const reads = f.requests.length
  await React.act(async () => { await i18n.changeLanguage('ja-JP') })
  assert.match(f.container.querySelector('[role="alert"]')!.textContent!, /参照先の画像/)
  await React.act(async () => { await i18n.changeLanguage('ar') })
  const localized = f.container.querySelector('[role="alert"]')!.textContent!
  assert.match(localized, /تعذّرت قراءة الصورة/)
  assert.match(localized, /السبب: .*workspace_missing/u)
  assert.ok(localized.includes('\u2068.monkeyai/design/s/artifacts/page/assets/شعار-京都.png\u2069'))
  assert.equal(document.activeElement, retry)
  assert.equal(retry.textContent, i18n.t('routeError.reload'))
  assert.equal(f.requests.length, reads)
  fail = false
  await React.act(async () => retry.click())
  assert.equal(f.state.documents.s.updatedAt, version)
  assert.equal(f.container.querySelector('[role="alert"]'), null)
  assert.ok(f.container.querySelector('iframe'))
})

test('missing committed HTML recovers during generation without a canvas revision change', async t => {
  const page: CanvasNode = { id: 'page', type: 'html', entry: 'artifacts/page/index.html', draft: false, x: 0, y: 0, width: 1440, height: 900, zIndex: 0 }
  let ready = false
  const f = await fixture(t, page, async (_method, args) => ready
    ? { path: args.path, kind: 'html', content: '<main>Recovered</main>' }
    : { path: args.path, kind: 'unavailable', reason: 'missing' })
  await f.render(true)
  await React.act(async () => { await new Promise(resolve => setTimeout(resolve, 550)) })
  assert.ok(f.container.querySelector('[role="alert"]'))
  ready = true
  await React.act(async () => { await new Promise(resolve => setTimeout(resolve, 1100)) })
  assert.equal(f.state.documents.s.updatedAt, 1)
  assert.match(f.container.querySelector('iframe')?.getAttribute('srcdoc') ?? '', /Recovered/)
  assert.equal(f.container.querySelector('[role="alert"]'), null)
})

test('a late failed request cannot replace a successful newer load', async t => {
  const page: CanvasNode = { id: 'page', type: 'html', entry: 'artifacts/page/index.html', x: 0, y: 0, width: 1440, height: 900, zIndex: 0 }
  let finish!: (value: unknown) => void
  let calls = 0
  const f = await fixture(t, page, async (_method, args) => ++calls === 1
    ? new Promise(resolve => { finish = resolve })
    : { path: args.path, kind: 'html', content: '<main>New content</main>' })
  // 同一版本的生命周期重读也必须使上一个请求失效。
  await f.render(true)
  await React.act(async () => { finish({ kind: 'unavailable', reason: 'binary' }) })
  assert.match(f.container.querySelector('iframe')?.getAttribute('srcdoc') ?? '', /New content/)
  assert.equal(f.container.querySelector('[role="alert"]'), null)
})

test('canvas read retries retain the final request error instead of reporting a missing file', async t => {
  let attempts = 0
  const f = await fixture(t, poster, async () => {
    attempts++
    throw new Error(attempts < 3 ? 'temporary_read_failure' : 'EACCES: permission denied')
  })
  await React.act(async () => { await new Promise(resolve => setTimeout(resolve, 550)) })
  const alert = f.container.querySelector('[role="alert"]')?.textContent ?? ''
  assert.equal(attempts, 3)
  assert.match(alert, /EACCES: permission denied/)
  assert.ok(alert.includes('.monkeyai/design/s/assets/images/composite.png'))
  assert.doesNotMatch(alert, /canvas_asset_unavailable|生成文件不存在或读取失败/)
})

test('oversized canvas images retain protected-link request failures', async t => {
  const f = await fixture(t, poster, async method => {
    if (method === '_monkeyai/workspace/link') throw new Error('workspace_link_denied')
    return { kind: 'unavailable', reason: 'too_large' }
  })
  const alert = f.container.querySelector('[role="alert"]')?.textContent ?? ''
  assert.match(alert, /workspace_link_denied/)
  assert.doesNotMatch(alert, /文件超过预览大小限制/)
})

test('unavailable canvas previews display the returned reason and requested path', async t => {
  for (const reason of ['missing', 'too_large', 'binary', 'not_file'] as const) await t.test(reason, async t => {
    const page: CanvasNode = { id: 'page', type: 'html', entry: 'artifacts/page/index.html', x: 0, y: 0, width: 1440, height: 900, zIndex: 0 }
    const f = await fixture(t, page, async (_method, args) => ({ path: args.path, kind: 'unavailable', reason }))
    if (reason === 'missing') await React.act(async () => { await new Promise(resolve => setTimeout(resolve, 550)) })
    const alert = f.container.querySelector('[role="alert"]')?.textContent ?? ''
    assert.ok(alert.includes(`（${reason}）`))
    assert.ok(alert.includes('.monkeyai/design/s/artifacts/page/index.html'))
    assert.doesNotMatch(alert, /生成文件不存在或读取失败/)
  })
})

test('poster navigation follows agent geometry only while running and preserves custom views', async t => {
  const f = await fixture(t, poster, undefined, undefined, { width: 1000, height: 700 })
  assert.equal(f.navigation().followNodeChanges, false)
  await f.render(true)
  assert.equal(f.navigation().followNodeChanges, true)
  assert.equal(f.navigation().fitMode, true)
  await React.act(async () => f.navigation().onView({ x: 120, y: 80 }, 0.42, 'custom'))
  await f.render(true)
  assert.equal(f.navigation().fitMode, false)
  assert.equal(f.navigation().scale, 0.42)
  await f.render(false)
  assert.equal(f.navigation().followNodeChanges, false)
  assert.equal(f.navigation().scale, 0.42)
})

test('first generated page fits after empty-canvas navigation without taking over later manual views', async t => {
  const viewport = { width: 858, height: 854 }
  const page: CanvasNode = { id: 'page', type: 'html', entry: 'artifacts/page/index.html', x: 0, y: 0, width: 1440, height: 900, zIndex: 0 }
  const f = await fixture(t, [], undefined, undefined, viewport)
  await f.render(true, 'prototype')
  await React.act(async () => f.navigation().onView({ x: -1000, y: 230 }, 1.27, 'custom'))
  assert.equal(f.navigation().fitMode, false)
  f.state.documents.s = { nodes: [page], updatedAt: 2 }
  await f.render(true, 'prototype')
  assert.equal(f.navigation().fitMode, true, '空画布上的手动镜头不能阻止首个生成页面适配')
  const view = fitWebPageView([page], viewport, f.navigation().fitInsets)
  await React.act(async () => f.navigation().onView(view.offset, view.scale))
  assert.ok(page.width * f.navigation().scale <= viewport.width * 0.72 + 1e-8)
  assert.ok(f.navigation().offset.y >= 0)
  assert.ok(f.navigation().offset.y + page.height * view.scale <= viewport.height)

  await React.act(async () => f.navigation().onView({ x: 100, y: -240 }, 0.7, 'custom'))
  f.state.documents.s = { nodes: [{ ...page, height: 12000 }], updatedAt: 3 }
  await f.render(true, 'prototype')
  assert.equal(f.navigation().fitMode, false, '首次适配后继续保留手动滚动和缩放')
  assert.equal(f.navigation().scale, 0.7)
  assert.deepEqual(f.navigation().offset, { x: 100, y: -240 })
  f.state.documents.s = { nodes: [], updatedAt: 4 }
  await f.render(true, 'prototype')
  f.state.documents.s = { nodes: [page], updatedAt: 5 }
  await f.render(true, 'prototype')
  assert.equal(f.navigation().fitMode, false, '撤销和重做不能重复抢镜头')
})

test('loading an existing scene does not mistake it for the first generated content', async t => {
  const f = await fixture(t, null, undefined, undefined, { width: 1000, height: 700 })
  await React.act(async () => f.navigation().onView({ x: 120, y: 80 }, 1.27, 'custom'))
  await f.render(true)
  f.state.documents.s = { nodes: [poster], updatedAt: 1 }
  await f.render(true)
  assert.equal(f.navigation().fitMode, false)
  assert.equal(f.navigation().scale, 1.27)
  assert.deepEqual(f.navigation().offset, { x: 120, y: 80 })
})

test('unselected poster pairs reserve input space before fitting without changing export dimensions', async t => {
  for (const viewport of [{ width: 1200, height: 800 }, { width: 800, height: 600 }]) await t.test(`${viewport.width}x${viewport.height}`, async t => {
    const f = await fixture(t, poster, undefined, undefined, viewport)
    const posters = [poster, { ...poster, id: 'poster-2', x: poster.width + 48 }]
    f.state.documents.s = { nodes: posters, updatedAt: 2 }
    await f.render()
    assert.equal(f.container.querySelector('.design-image-composer-position'), null)
    const { fitInsets, onView } = f.navigation()
    const fitted = fitSessionView(posters, viewport, undefined, fitInsets)
    const availableHeight = Math.min(COMPOSER_HEIGHT, composerMaxHeight(viewport.height))
    for (const node of posters) {
      const bottom = fitted.offset.y + (node.y + node.height) * fitted.scale
      assert.ok(bottom + 12 + availableHeight <= viewport.height - CANVAS_EDGE + 1e-8)
    }
    await React.act(async () => onView(fitted.offset, fitted.scale))
    f.state.selected.s = { nodeIds: ['poster-2'], focusedNodeId: 'poster-2' }
    await f.render()
    const composer = f.container.querySelector<HTMLElement>('.design-image-composer-position')
    assert.ok(composer)
    assert.ok(Number.parseFloat(composer.style.top) + availableHeight <= viewport.height - CANVAS_EDGE + 1e-8)
    assert.deepEqual(f.navigation().fitInsets, fitInsets, '点选海报前后应保持相同的默认预留空间')
    assert.equal(f.navigation().scale, fitted.scale)
    assert.deepEqual(posters.map(node => [node.width, node.height]), [[1080, 1440], [1080, 1440]])
  })
})

test('HTML previews use a compact viewport-relative fit without resizing pages or slides', async t => {
  for (const viewport of [{ width: 1200, height: 800 }, { width: 800, height: 600 }, { width: 360, height: 640 }]) await t.test(`${viewport.width}x${viewport.height}`, async t => {
    const page: CanvasNode = { id: 'page', type: 'html', entry: 'artifacts/page/index.html', x: 0, y: 0, width: 1440, height: 900, zIndex: 1 }
    const f = await fixture(t, page, undefined, undefined, viewport)
    const fitted = fitSessionView([page], viewport, undefined, f.navigation().fitInsets)
    assert.ok(page.width * fitted.scale <= viewport.width * 0.72 + 1e-8)
    assert.ok(page.height * fitted.scale <= viewport.height * 0.6 + 1e-8)
    f.state.selected.s = { nodeIds: ['page'], focusedNodeId: 'page' }
    await f.render()
    assert.deepEqual(fitSessionView([page], viewport, page, f.navigation().fitInsets), fitted)
    assert.deepEqual([page.width, page.height], [1440, 900])
    f.state.documents.s = { nodes: [{ ...page, slideIndex: 0 }], updatedAt: 2 }
    await f.render()
    assert.deepEqual(f.navigation().fitInsets, editorViewportInsets(viewport.height), '幻灯片不采用普通 HTML 的紧凑适配')
    f.state.documents.s = { nodes: [page, poster], updatedAt: 3 }
    await f.render()
    assert.deepEqual(f.navigation().fitInsets, editorViewportInsets(viewport.height, COMPOSER_HEIGHT), '混合海报仍保留图片输入框空间')
  })
})

test('prototype pages fit their width and scroll without changing the page dimensions', async t => {
  const viewport = { width: 1000, height: 700 }
  const page: CanvasNode = { id: 'page', type: 'html', entry: 'artifacts/page/index.html', x: 0, y: 0, width: 1440, height: 12000, zIndex: 0 }
  const f = await fixture(t, page, undefined, undefined, viewport)
  assert.equal(f.navigation().fitWebPages, false, '普通 HTML 海报不启用网页原型适配')
  await f.render(true, 'prototype')
  assert.equal(f.navigation().fitWebPages, true)
  const view = fitWebPageView([page], viewport, f.navigation().fitInsets)
  await React.act(async () => f.navigation().onView(view.offset, view.scale))
  const canvas = f.container.querySelector('.design-canvas-viewport')!
  await React.act(async () => canvas.dispatchEvent(new window.WheelEvent('wheel', { bubbles: true, cancelable: true, deltaY: 240 })))
  assert.equal(f.navigation().fitMode, false, '上下滚动转为手动镜头，后续生成不能跳回顶部')
  assert.equal(f.navigation().scale, view.scale, '滚动不缩放页面')
  assert.equal(f.navigation().offset.y, view.offset.y - 240)
  assert.deepEqual(f.state.documents.s.nodes, [page], '不修改页面或导出尺寸')
})

test('long prototype toolbar stays operable while scrolling and hides with an offscreen page', async t => {
  const viewport = { width: 1000, height: 700 }
  const page: CanvasNode = { id: 'page', type: 'html', entry: 'artifacts/page/index.html', x: 0, y: 0, width: 1440, height: 12000, zIndex: 0 }
  const f = await fixture(t, page, undefined, undefined, viewport)
  f.state.selected.s = { nodeIds: ['page'], focusedNodeId: 'page' }
  await f.render(false, 'prototype')
  const view = fitWebPageView([page], viewport, f.navigation().fitInsets)
  await React.act(async () => f.navigation().onView(view.offset, view.scale))
  const toolbar = () => f.container.querySelector<HTMLElement>('.design-canvas-editing-toolbar')!
  assert.equal(Number.parseFloat(toolbar().style.top), view.offset.y)
  const canvas = f.container.querySelector('.design-canvas-viewport')!
  for (const deltaY of [240, 2000, 3500]) {
    await React.act(async () => canvas.dispatchEvent(new window.WheelEvent('wheel', { bubbles: true, cancelable: true, deltaY })))
    assert.equal(toolbar().style.top, '58px', '网页顶部离屏后工具栏不能跳到页尾')
    assert.equal(toolbar().classList.contains('is-below'), false)
    assert.notEqual(toolbar().style.visibility, 'hidden')
  }
  for (const offset of [{ x: -2000, y: -1000 }, { x: view.offset.x, y: -7000 }, { x: view.offset.x, y: 800 }]) {
    await React.act(async () => f.navigation().onView(offset, view.scale, 'custom'))
    assert.equal(toolbar().style.visibility, 'hidden', '页面完全离屏时不能留下悬空工具栏')
  }
  await React.act(async () => f.navigation().onView({ ...view.offset, y: -240 }, view.scale, 'custom'))
  await f.render(false, 'image')
  assert.equal(toolbar().classList.contains('is-below'), true, '普通 HTML 海报保持原工具栏布局')
  f.state.documents.s = { nodes: [{ ...page, slideIndex: 1 }], updatedAt: 2 }
  await f.render(false, 'prototype')
  assert.equal(toolbar().classList.contains('is-below'), true, '幻灯片保持原工具栏布局')
})

test('real prototype editor forwards iframe scrolling and pointer-anchored zoom to the canvas', async t => {
  const viewport = { width: 1000, height: 700 }
  const page: CanvasNode = { id: 'page', type: 'html', entry: 'artifacts/page/index.html', x: 0, y: 0, width: 1440, height: 12000, contentWidth: 1440, contentHeight: 12000, zIndex: 0 }
  const html = '<!doctype html><html><body><h1>网页</h1></body></html>'
  const f = await fixture(t, page, async (_method, args) => ({ path: args.path, kind: 'html', content: html }), undefined, viewport, true)
  f.state.selected.s = { nodeIds: ['page'], focusedNodeId: 'page' }
  await f.render(false, 'prototype')
  const view = fitWebPageView([page], viewport, f.navigation().fitInsets)
  await React.act(async () => f.navigation().onView(view.offset, view.scale))
  await React.act(async () => [...f.container.querySelectorAll<HTMLButtonElement>('button')].find(button => button.textContent === '编辑')!.click())
  const iframe = f.container.querySelector<HTMLIFrameElement>('iframe[title="HTML 内容编辑"]')!
  const frameDocument = iframe.contentDocument!
  frameDocument.open(); frameDocument.write(html); frameDocument.close()
  Object.defineProperties(iframe, { clientWidth: { value: 1440 }, clientHeight: { value: 12000 } })
  iframe.getBoundingClientRect = () => {
    const { offset, scale } = f.navigation()
    return { left: offset.x, top: offset.y, width: page.width * scale, height: page.height * scale } as DOMRect
  }
  const canvas = f.container.querySelector<HTMLElement>('.design-canvas-viewport')!
  canvas.getBoundingClientRect = () => ({ left: 0, top: 0, width: viewport.width, height: viewport.height }) as DOMRect
  await React.act(async () => iframe.dispatchEvent(new window.Event('load')))
  await React.act(async () => iframe.dispatchEvent(new window.Event('load')))
  const FrameWheelEvent = (iframe.contentWindow as Window & typeof globalThis).WheelEvent
  const frameBody = frameDocument.body
  const wheel = async (options: WheelEventInit) => {
    const event = new FrameWheelEvent('wheel', { bubbles: true, cancelable: true, ...options })
    await React.act(async () => frameBody.dispatchEvent(event))
    return event
  }
  const scroll = await wheel({ deltaX: 30, deltaY: 240 })
  assert.equal(scroll.defaultPrevented, true, '由画布接管滚动，避免 iframe 再滚一次')
  assert.equal(f.navigation().offset.y, view.offset.y - 240, 'iframe 正文事件移动真实画布且不重复转发')
  assert.equal(f.navigation().offset.x, view.offset.x - 30)
  assert.equal(f.navigation().scale, view.scale)
  assert.equal(f.navigation().fitMode, false)
  assert.equal(f.container.querySelector<HTMLElement>('.design-canvas-editing-toolbar')!.style.top, '58px')
  const before = { offset: { ...f.navigation().offset }, scale: f.navigation().scale }
  const clientX = 400, clientY = 600
  const expectedScale = before.scale * Math.exp(.12)
  const screenX = before.offset.x + clientX * before.scale
  const screenY = before.offset.y + clientY * before.scale
  await wheel({ ctrlKey: true, deltaY: -60, clientX, clientY })
  assert.equal(f.navigation().scale, expectedScale)
  assert.ok(Math.abs(f.navigation().offset.x - (screenX - clientX * expectedScale)) < 1e-8)
  assert.ok(Math.abs(f.navigation().offset.y - (screenY - clientY * expectedScale)) < 1e-8)
  const done = [...f.container.querySelectorAll<HTMLButtonElement>('button')].find(button => button.textContent === '完成')!
  await React.act(async () => done.click())
  const after = { ...f.navigation().offset }
  const staleEvent = await wheel({ deltaY: 240 })
  assert.equal(staleEvent.defaultPrevented, false, '退出编辑后移除旧文档的滚轮监听')
  assert.deepEqual(f.navigation().offset, after)
  assert.deepEqual(f.state.documents.s.nodes, [page], '滚动和缩放不修改网页或导出尺寸')
})

test('image placeholder follows empty state rather than the container title after generation', async t => {
  const blank: ImageCanvasNode = { ...poster, id: 'image-container', title: '图片容器', source: 'assets/images/blank.png', empty: true }
  const f = await fixture(t, blank, async (_method, args) => ({ path: args.path, kind: 'image', imageUrl: `data:image/png;base64,${args.path?.endsWith('blank.png') ? 'AA==' : 'AQ=='}` }))
  assert.equal(f.container.querySelector('.design-canvas-image-placeholder strong')?.textContent, '空白图片容器')
  f.state.documents.s = { nodes: [{ ...blank, title: '滑雪猫图片' }], updatedAt: 2 }
  await f.render()
  assert.ok(f.container.querySelector('.design-canvas-image-placeholder'), '未填充的容器改名后仍应显示空状态提示')
  for (const empty of [undefined, false]) {
    f.state.documents.s = { nodes: [{ ...blank, source: 'assets/images/generated.png', empty }], updatedAt: empty === undefined ? 3 : 4 }
    await f.render()
    const image = f.container.querySelector<HTMLImageElement>('.design-canvas-node-content img')
    assert.equal(image?.getAttribute('src'), 'data:image/png;base64,AQ==')
    assert.equal(image?.getAttribute('alt'), '图片容器')
    assert.equal(f.container.querySelector('.design-canvas-image-placeholder'), null, '生成完成后即使保留原名也不能覆盖空白提示')
  }
  f.state.documents.s = { nodes: [blank], updatedAt: 5 }
  await f.render()
  assert.ok(f.container.querySelector('.design-canvas-image-placeholder'), '恢复空容器时应重新显示提示')
})

test('empty image container text stays readable at low and high canvas zoom', async t => {
  const blank: ImageCanvasNode = { ...poster, id: 'blank', title: '图片容器', source: 'assets/images/blank.png', empty: true }
  const f = await fixture(t, blank, async (_method, args) => ({ path: args.path, kind: 'image', imageUrl: 'data:image/png;base64,AA==' }))
  assert.ok(f.container.querySelector('.design-canvas-image-placeholder strong'))
  for (const scale of [0.1, 0.29, 0.5, 1, 2, 4]) {
    await React.act(async () => f.navigation().onView({ x: 0, y: 0 }, scale, 'custom'))
    const world = f.container.querySelector<HTMLElement>('.design-canvas-world')!
    for (const [property, screenSize] of [['--image-placeholder-font-size', 22], ['--image-placeholder-hint-font-size', 16], ['--image-placeholder-padding', 12], ['--placeholder-gap', 8]] as const) {
      assert.ok(Math.abs(Number.parseFloat(world.style.getPropertyValue(property)) * scale - screenSize) < 1e-8, `${property} 应保持固定屏幕尺寸`)
    }
  }
  const css = readFileSync(new URL('../src/features/design-canvas/design-canvas.css', import.meta.url), 'utf8')
  assert.match(css, /\.design-canvas-image-placeholder strong\s*\{[^}]*font-size:\s*var\(--image-placeholder-font-size,\s*22px\)/)
  assert.match(css, /\.design-canvas-image-placeholder span\s*\{[^}]*font-size:\s*var\(--image-placeholder-hint-font-size,\s*16px\)/)
})

test('oversized poster images render from a workspace link instead of the preview size error', async t => {
  const { container, requests } = await fixture(t)
  const image = container.querySelector<HTMLImageElement>('.design-canvas-node img')
  assert.equal(image?.getAttribute('src'), 'http://127.0.0.1/files/poster.png')
  assert.equal(container.querySelector('.design-canvas-node-failure'), null)
  assert.deepEqual(requests.map(item => item[0]), ['_monkeyai/workspace/read', '_monkeyai/workspace/link'])
  assert.equal(requests[1]?.[1].path, '.monkeyai/design/s/assets/images/composite.png')
})

test('composite canvas nodes load only their thumbnail and refresh it after recomposition', async t => {
  let version = 1
  const { container, requests, state, render } = await fixture(t, { ...poster, compositeKey: 'align:bg,text', preview: 'previews/poster.png' }, async (method, args) => {
    assert.equal(method, '_monkeyai/workspace/read')
    assert.equal(args.path, '.monkeyai/design/s/previews/poster.png')
    return { path: `/workspace/${args.path}`, kind: 'image', imageUrl: `data:image/png;base64,thumb${version}` }
  })
  assert.equal(container.querySelector('.design-canvas-node img')?.getAttribute('src'), 'data:image/png;base64,thumb1')
  assert.equal(requests.length, 1, 'no original is read to display the thumbnail')
  version = 2
  state.documents.s.updatedAt++
  await render()
  assert.equal(container.querySelector('.design-canvas-node img')?.getAttribute('src'), 'data:image/png;base64,thumb2')
  assert.equal(requests.length, 2)
})

test('a missing composite thumbnail falls back directly to the protected original link', async t => {
  const { container, requests } = await fixture(t, { ...poster, compositeKey: 'align:bg,text', preview: 'previews/poster.png' }, async (method, args) => method === '_monkeyai/workspace/read'
    ? { path: args.path, kind: 'unavailable', reason: 'missing' }
    : { url: 'http://127.0.0.1/files/original.png' })
  assert.equal(container.querySelector('.design-canvas-node img')?.getAttribute('src'), 'http://127.0.0.1/files/original.png')
  assert.deepEqual(requests.map(([method]) => method), ['_monkeyai/workspace/read', '_monkeyai/workspace/link'])
  assert.equal(requests[1]?.[1].path, '.monkeyai/design/s/assets/images/composite.png')
})

test('legacy composites without thumbnails use the original file channel', async t => {
  const { container, requests } = await fixture(t, { ...poster, compositeKey: 'align:bg,text' })
  assert.equal(container.querySelector('.design-canvas-node img')?.getAttribute('src'), 'http://127.0.0.1/files/poster.png')
  assert.deepEqual(requests.map(([method]) => method), ['_monkeyai/workspace/link'])
})

test('the canvas download action fetches the original through a file link, not workspace/read', async t => {
  const original = new Blob([new Uint8Array(13 * 1024 * 1024)], { type: 'image/png' })
  let downloaded: Blob | undefined
  const requests: string[] = []
  t.mock.method(globalThis, 'fetch', async (url: string) => {
    assert.equal(url, 'http://127.0.0.1/files/original.png')
    return { ok: true, blob: async () => original }
  })
  const f = await fixture(t, { ...poster, compositeKey: 'align:bg,text', preview: 'previews/poster.png' }, async (method, args) => {
    requests.push(method)
    if (method === '_monkeyai/workspace/read') {
      assert.equal(args.path, '.monkeyai/design/s/previews/poster.png')
      return { path: args.path, kind: 'image', imageUrl: 'data:image/png;base64,thumb' }
    }
    assert.equal(args.path, '.monkeyai/design/s/assets/images/composite.png')
    return { url: 'http://127.0.0.1/files/original.png' }
  }, async (node, _members, designPath, read, format) => {
    assert.equal(format, 'png')
    downloaded = await read(`${designPath}/${node.type === 'image' ? node.source : ''}`)
  })
  f.state.selected.s = { nodeIds: ['poster'], focusedNodeId: 'poster' }
  await f.render()
  const button = [...f.container.querySelectorAll<HTMLButtonElement>('button')].find(element => element.textContent === 'PNG')
  assert.ok(button)
  await React.act(async () => button.click())
  assert.equal(downloaded, original)
  assert.deepEqual(requests, ['_monkeyai/workspace/read', '_monkeyai/workspace/link'])
})

test('downloading the original HTML node resolves its composite original instead of the shared thumbnail', async t => {
  const original = new Blob(['full-resolution'], { type: 'image/png' })
  let downloaded: Blob | undefined
  t.mock.method(globalThis, 'fetch', async () => ({ ok: true, blob: async () => original }))
  const text: CanvasNode = { id: 'text', type: 'html', entry: 'artifacts/text/index.html', preview: 'previews/poster.png', x: 0, y: 0, width: 1080, height: 1440, zIndex: 0 }
  const f = await fixture(t, text, async (method, args) => {
    if (method === '_monkeyai/workspace/link') {
      assert.equal(args.path, '.monkeyai/design/s/assets/images/composite.png')
      return { url: 'http://127.0.0.1/files/original.png' }
    }
    return args.path?.endsWith('index.html')
      ? { path: args.path, kind: 'html', content: '<!doctype html><h1>Poster text</h1>' }
      : { path: args.path, kind: 'image', imageUrl: 'data:image/png;base64,thumb' }
  }, async (node, _members, designPath, read) => {
    assert.equal(node.type, 'html')
    downloaded = await read(`${designPath}/${node.type === 'html' ? node.preview : ''}`)
  })
  f.state.documents.s.nodes.push({ ...poster, compositeKey: 'align:bg,text', preview: 'previews/poster.png' })
  f.state.selected.s = { nodeIds: ['text'], focusedNodeId: 'text' }
  await f.render()
  const button = [...f.container.querySelectorAll<HTMLButtonElement>('button')].find(element => element.textContent === 'PNG')
  assert.ok(button)
  await React.act(async () => button.click())
  assert.equal(downloaded, original)
})

test('a corrupt thumbnail falls back once and an unreadable original shows an error', async t => {
  const { container, requests } = await fixture(t, { ...poster, compositeKey: 'align:bg,text', preview: 'previews/poster.png' }, async (method, args) => method === '_monkeyai/workspace/read'
    ? { path: `/workspace/${args.path}`, kind: 'image', imageUrl: 'data:image/png;base64,broken' }
    : { url: 'http://127.0.0.1/files/original.png' })
  await React.act(async () => { container.querySelector('.design-canvas-node img')!.dispatchEvent(new window.Event('error')) })
  assert.equal(container.querySelector('.design-canvas-node img')?.getAttribute('src'), 'http://127.0.0.1/files/original.png')
  await React.act(async () => { container.querySelector('.design-canvas-node img')!.dispatchEvent(new window.Event('error')) })
  assert.match(container.textContent ?? '', /图片文件损坏或无法解码/)
  assert.equal(requests.filter(([method]) => method === '_monkeyai/workspace/link').length, 1, 'decoding errors cannot cause an endless retry loop')
})
