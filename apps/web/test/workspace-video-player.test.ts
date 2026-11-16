/**
 * [INPUT]: 真实播放器 DOM、可控可见性/时间/文件通道与媒体事件。
 * [OUTPUT]: 验证离屏释放、前台互斥与自动/悬停预览隔离、续签恢复、超时、解码失败、原文件变化及下载并发/取消。
 * [POS]: 对话和文件预览共用生命周期的异常场景回归。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
import { test, type TestContext } from 'node:test'
import type { ClientContext } from '@agentclientprotocol/sdk'
import assert from 'node:assert/strict'
import * as React from 'react'
import { createSourceLoader, fakeTranslation } from './helpers/load-source.ts'
import { createMarkdownDom } from './helpers/markdown-dom.ts'

async function fixture(t: TestContext, count = 1) {
  const dom = createMarkdownDom()
  const { createRoot } = await import('react-dom/client')
  const pauses = new WeakMap<HTMLMediaElement, boolean>()
  t.mock.method(window.HTMLMediaElement.prototype, 'pause', function (this: HTMLMediaElement) { const changed = pauses.get(this) === false; pauses.set(this, true); if (changed) this.dispatchEvent(new window.Event('pause')) })
  t.mock.method(window.HTMLMediaElement.prototype, 'play', async function (this: HTMLMediaElement) { pauses.set(this, false); this.dispatchEvent(new window.Event('play')) })
  Object.defineProperty(window.HTMLMediaElement.prototype, 'paused', { configurable: true, get() { return pauses.get(this) !== false } })
  let links = 0, remote = false, etag = 'original'
  let head = async (_signal?: AbortSignal) => new Response(null, { headers: { ETag: etag } })
  t.mock.method(globalThis, 'fetch', async (_url: unknown, options: RequestInit) => { assert.equal(options.method, 'HEAD'); return head(options.signal as AbortSignal) })
  const cancelled: string[] = [], released: string[] = [], references: unknown[] = []
  let save = async (_sessionId: string, _path: string, _id: string): Promise<{ saved: boolean }> => ({ saved: true })
  const loader = createSourceLoader({
    'react-i18next': fakeTranslation(),
    '@/services/acp': { connect: async () => ({ request: async () => ({ url: `http://localhost/video-${++links}.mp4` }) }) },
    '@/services/acp/files': { clientFiles: { isRemote: () => remote, resourceUrl: async (agent: ClientContext, request: { sessionId: string; path: string; fileRef?: unknown }) => { if (remote) { references.push(request.fileRef); return `http://localhost/remote-${++links}` }; if (request.fileRef) throw new Error('device_target_changed'); return (await agent.request<{ url: string }>('_monkeyai/workspace/link', request)).url }, releaseResource: (url: string) => { if (url.includes('/remote-')) released.push(url) }, save: async (_agent: unknown, request: { sessionId: string; path: string }, signal: AbortSignal) => { await save(request.sessionId, request.path, 'remote'); signal.throwIfAborted() } } },
    '@/services/host': { host: { kind: 'electron', saveWorkspaceVideo: (...args: [string, string, string]) => save(...args), cancelWorkspaceVideo: async (id: string) => { cancelled.push(id) }, files: { media: async () => `http://localhost/remote-${++links}`, releaseMedia: async (url: string) => { released.push(url) } } } },
    './GeneratedVideoControls': { GeneratedVideoControls: ({ onDownload, saving }: { onDownload(): void; saving: boolean }) => React.createElement('button', { 'data-download': true, onClick: onDownload, disabled: saving }, 'download') },
  })
  const { WorkspaceVideoPlayer } = loader.load(loader.source('shared/ui/WorkspaceVideoPlayer.tsx'))
  const container = document.createElement('div'); document.body.append(container)
  const root = createRoot(container)
  const render = (active = true, fileRef?: object) => React.act(async () => root.render(React.createElement(React.Fragment, null, ...Array.from({ length: count }, (_, i) => React.createElement(WorkspaceVideoPlayer, { key: i, sessionId: 'session', path: `video-${i}.mp4`, fileRef, active })))))
  t.after(async () => { await React.act(async () => root.unmount()); container.remove(); dom.close() })
  return { dom, container, render, cancelled, released, references, links: () => links,
    head: (fn: typeof head) => { head = fn }, etag: (value: string) => { etag = value }, remote: () => { remote = true }, save: (fn: typeof save) => { save = fn } }
}
const event = (video: HTMLVideoElement, name: string) => React.act(async () => video.dispatchEvent(new window.Event(name)))
async function ready(video: HTMLVideoElement) {
  Object.defineProperties(video, { duration: { configurable: true, value: 600 }, readyState: { configurable: true, value: 4 }, videoWidth: { configurable: true, value: 1920 }, videoHeight: { configurable: true, value: 1080 } })
  await event(video, 'loadedmetadata'); await event(video, 'canplay')
}
const click = (element: HTMLElement) => React.act(async () => element.click())

test('offscreen videos pause and release their source, returning restores position without autoplay', async t => {
  t.mock.timers.enable({ apis: ['setTimeout'] })
  const f = await fixture(t)
  await f.render(); assert.equal(f.links(), 0)
  await f.dom.reveal(); const video = f.container.querySelector('video')!; await ready(video)
  video.currentTime = 123; await React.act(async () => video.play())
  await f.dom.conceal(); assert.equal(video.paused, true)
  await React.act(async () => t.mock.timers.tick(15_001))
  assert.equal(f.container.querySelector('video'), null); assert.equal(video.hasAttribute('src'), false)
  await f.dom.reveal(); const replacement = f.container.querySelector('video')!; await ready(replacement)
  assert.equal(replacement.currentTime, 123); assert.equal(replacement.paused, true)
})

test('leaving picture-in-picture while offscreen resumes pause and resource release', async t => {
  t.mock.timers.enable({ apis: ['setTimeout'] })
  const f = await fixture(t); await f.render(); await f.dom.reveal()
  const video = f.container.querySelector('video')!; await ready(video)
  await React.act(async () => video.play())
  Object.defineProperty(document, 'pictureInPictureElement', { configurable: true, value: video })
  await event(video, 'enterpictureinpicture'); await f.dom.conceal()
  await React.act(async () => t.mock.timers.tick(15_001))
  assert.equal(video.paused, false); assert.ok(f.container.querySelector('video'))
  Object.defineProperty(document, 'pictureInPictureElement', { configurable: true, value: null })
  await event(video, 'leavepictureinpicture'); assert.equal(video.paused, true)
  await React.act(async () => t.mock.timers.tick(15_001))
  assert.equal(f.container.querySelector('video'), null)
})

test('hiding the document pauses playback', async t => {
  const f = await fixture(t); await f.render(); await f.dom.reveal()
  const video = f.container.querySelector('video')!; await ready(video); await React.act(async () => video.play())
  Object.defineProperty(document, 'hidden', { configurable: true, value: true })
  await React.act(async () => document.dispatchEvent(new window.Event('visibilitychange')))
  assert.equal(video.paused, true)
})

test('playing a second card pauses the first card', async t => {
  const f = await fixture(t, 2); await f.render(); await f.dom.reveal()
  const [first, second] = [...f.container.querySelectorAll('video')]
  await ready(first!); await ready(second!)
  await React.act(async () => first!.play()); assert.equal(first!.paused, false)
  await React.act(async () => second!.play()); assert.equal(first!.paused, true); assert.equal(second!.paused, false)
})

test('decorative autoplay videos do not interrupt a foreground video', async t => {
  const f = await fixture(t); await f.render(); await f.dom.reveal()
  const video = f.container.querySelector('video')!; await ready(video)
  await React.act(async () => video.play())
  const background = document.createElement('video')
  background.muted = true; background.autoplay = true; background.loop = true
  document.body.append(background)
  t.after(() => background.remove())
  await React.act(async () => background.play())
  assert.equal(video.paused, false, '动态壁纸或示例缩略视频不能抢占用户正在看的视频')
  background.autoplay = false
  for (const marker of ['hoverPreviewStarting', 'hoverPreviewActive']) {
    background.dataset[marker] = 'true'
    await React.act(async () => background.play())
    assert.equal(video.paused, false, '悬停预览不能打断前台播放')
    delete background.dataset[marker]
  }
  background.autoplay = true; background.dataset.hoverPreviewActive = 'true'; background.dataset.userPlayback = 'true'
  await React.act(async () => background.play())
  assert.equal(video.paused, true, '用户主动播放另一视频仍触发互斥')
})

test('renewal restores playback position, speed, volume, mute and the intention to play', async t => {
  const f = await fixture(t); await f.render(); await f.dom.reveal()
  const first = f.container.querySelector('video')!; await ready(first)
  first.currentTime = 125; first.playbackRate = 1.5; first.volume = 0.4; first.muted = true
  await React.act(async () => first.play()); await event(first, 'error')
  const second = f.container.querySelector('video')!; assert.notEqual(second, first); await ready(second)
  assert.equal(second.currentTime, 125); assert.equal(second.playbackRate, 1.5); assert.equal(second.volume, 0.4); assert.equal(second.muted, true); assert.equal(second.paused, false)
})

test('unsupported codecs do not repeatedly renew grants and still offer original-file downloads', async t => {
  const f = await fixture(t); await f.render(); await f.dom.reveal()
  const video = f.container.querySelector('video')!
  Object.defineProperty(video, 'error', { value: { code: 4 } })
  await event(video, 'error')
  assert.equal(f.links(), 1); assert.match(f.container.querySelector('[role=alert]')!.textContent!, /video.unsupported/)
  assert.equal(f.container.querySelector<HTMLButtonElement>('.message-video-download')!.disabled, false)
})

for (const [status, key] of [[404, 'missing'], [403, 'denied'], [413, 'tooLarge']] as const) test(`HTTP ${status} has a specific explanation`, async t => {
  const f = await fixture(t); f.head(async () => new Response(null, { status }))
  await f.render(); await f.dom.reveal()
  assert.match(f.container.querySelector('[role=alert]')!.textContent!, new RegExp(`video.${key}`))
  assert.equal(f.container.querySelector('video'), null)
})

test('stalled playback renews only once and then exposes a retryable timeout', async t => {
  t.mock.timers.enable({ apis: ['setTimeout'] })
  const f = await fixture(t); await f.render(); await f.dom.reveal()
  await event(f.container.querySelector('video')!, 'waiting')
  await React.act(async () => t.mock.timers.tick(30_001)); assert.equal(f.links(), 2)
  await React.act(async () => t.mock.timers.tick(30_001))
  assert.match(f.container.querySelector('[role=alert]')!.textContent!, /video.timeout/)
})

test('a replaced file requires confirmation before restoring an old playback position', async t => {
  const f = await fixture(t); await f.render(); await f.dom.reveal()
  const first = f.container.querySelector('video')!; await ready(first); first.currentTime = 123
  f.etag('replacement'); await event(first, 'error')
  assert.match(f.container.querySelector('[role=alert]')!.textContent!, /video.changed/)
  await click([...f.container.querySelectorAll('button')].find(button => button.textContent === 'session.retry')!)
  const second = f.container.querySelector('video')!; await ready(second); assert.equal(second.currentTime, 0)
})

test('downloads have a shared concurrency limit and cancellation is passed to the native task', async t => {
  const f = await fixture(t, 3); await f.render(); await f.dom.reveal()
  const finishes: (() => void)[] = []
  f.save(async () => new Promise(resolve => { finishes.push(() => resolve({ saved: true })) }))
  const buttons = [...f.container.querySelectorAll<HTMLButtonElement>('.message-video-download')]
  await click(buttons[0]!); await click(buttons[1]!); await click(buttons[2]!)
  assert.equal(finishes.length, 2); assert.match(f.container.textContent!, /video.downloadBusy/)
  await click([...f.container.querySelectorAll('button')].find(button => button.textContent === 'video.cancelDownload')!)
  assert.equal(f.cancelled.length, 1)
  await React.act(async () => finishes.forEach(finish => finish()))
})

test('an exact remote file reference is preserved through playback authorization', async t => {
  const f = await fixture(t); f.remote()
  const fileRef = { serverId: 'server', userId: 'user', machineId: 'device', sessionId: 'session', path: 'video-0.mp4' }
  await f.render(true, fileRef); await f.dom.reveal()
  assert.deepEqual(f.references, [fileRef])
})

test('remote preview uses only the authenticated host transport and releases its media URL', async t => {
  const f = await fixture(t); f.remote(); await f.render(); await f.dom.reveal()
  assert.match(f.container.querySelector('video')!.src, /remote-1/)
  await f.render(false)
  assert.equal(f.released.length, 1)
})
