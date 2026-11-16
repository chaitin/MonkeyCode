/**
 * [INPUT]: 真实 React DOM、来源会话及本机视频签名/保存替身。
 * [OUTPUT]: 验证文件视频直接预览、激活暂停、续签上限、迟到响应、下载和设备边界。
 * [POS]: 文件查看区视频回归，不使用模型或真实远程设备。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
import { test, type TestContext } from 'node:test'
import type { ClientContext } from '@agentclientprotocol/sdk'
import type { DeviceFileRef } from '@monkeyai/protocol'
import assert from 'node:assert/strict'
import * as React from 'react'
import { isVideoPreviewPath } from '../src/shared/file-preview.ts'
import { createSourceLoader, fakeTranslation } from './helpers/load-source.ts'
import { createMarkdownDom } from './helpers/markdown-dom.ts'

const scope = { accountId: 'account', sessionId: 'original' }
const path = '/project/clips/example.mp4'

test('video preview detection accepts supported containers without mistaking other files for videos', () => {
  for (const extension of ['mp4', 'M4V', 'webm', 'mov', 'ogv']) assert.equal(isVideoPreviewPath('clips/example.' + extension), true)
  for (const file of ['video.mp4.txt', 'poster.png', 'readme.md', 'video.mp4/child', 'file.ts']) assert.equal(isVideoPreviewPath(file), false)
})

async function fixture(t: TestContext) {
  const dom = createMarkdownDom()
  const { createRoot } = await import('react-dom/client')
  let remote = false, pauses = 0
  const requests: { sessionId: string; path: string }[] = []
  const saved: { sessionId: string; path: string; downloadId: string }[] = []
  let respond = async (_request: { sessionId: string; path: string }): Promise<{ url: string }> => ({ url: `http://localhost/video-${requests.length}.mp4` })
  t.mock.method(window.HTMLMediaElement.prototype, 'pause', () => { pauses++ })
  t.mock.method(window.HTMLMediaElement.prototype, 'load', () => {})
  t.mock.method(globalThis, 'fetch', async (_url: unknown, options: RequestInit) => {
    assert.equal(options.method, 'HEAD', '界面只读取元数据，不读取原文件字节')
    return new Response(null, { headers: { ETag: 'original' } })
  })
  const loader = createSourceLoader({
    'react-i18next': fakeTranslation(),
    '@/services/acp': { connect: async () => ({ request: async (_method: string, params: { sessionId: string; path: string }) => { requests.push(params); return respond(params) } }) },
    '@/services/acp/files': { clientFiles: { isRemote: () => remote, resourceUrl: async (agent: ClientContext, request: { sessionId: string; path: string; fileRef?: DeviceFileRef }) => { if (remote) throw new Error('remote_files_unavailable'); if (request.fileRef) throw new Error('device_target_changed'); return (await agent.request<{ url: string }>('_monkeyai/workspace/link', { sessionId: request.sessionId, path: request.path })).url }, releaseResource() {} } },
    '@/services/host': { host: { kind: 'electron', saveWorkspaceVideo: async (sessionId: string, path: string, downloadId: string) => { saved.push({ sessionId, path, downloadId }); return { saved: true } }, cancelWorkspaceVideo: async () => {} } },
    './GeneratedVideoControls': { GeneratedVideoControls: ({ onDownload, saving }: { onDownload(): void; saving: boolean }) => React.createElement('button', { 'data-download': true, disabled: saving, onClick: onDownload }, 'download') },
  })
  const { VideoFilePreview } = loader.load(loader.source('features/workspace/VideoFilePreview.tsx')) as { VideoFilePreview: React.ComponentType<{ scope: typeof scope; path: string; active: boolean }> }
  const container = document.createElement('div')
  document.body.append(container)
  const root = createRoot(container)
  t.after(async () => { await React.act(async () => root.unmount()); container.remove(); dom.close() })
  return {
    container, requests, saved, pauses: () => pauses,
    render: (active = true, sessionId = scope.sessionId, file = path) => React.act(async () => root.render(React.createElement(VideoFilePreview, { scope: { ...scope, sessionId }, path: file, active }))),
    respond: (callback: typeof respond) => { respond = callback },
    remote: () => { remote = true },
  }
}

const click = (element: HTMLElement) => React.act(async () => element.click())

test('file video requests the source session only when active and pauses when leaving the panel', async t => {
  const f = await fixture(t)
  await f.render(false)
  assert.equal(f.requests.length, 0)
  await f.render()
  const video = f.container.querySelector('video')!
  assert.ok(video)
  assert.equal(video.controls, false)
  assert.equal(video.autoplay, false)
  assert.equal(video.preload, 'metadata')
  assert.deepEqual(f.requests, [{ sessionId: 'original', path }])
  Object.defineProperties(video, { videoWidth: { value: 720 }, videoHeight: { value: 1280 } })
  await React.act(async () => { video.dispatchEvent(new window.Event('loadedmetadata')) })
  assert.equal(f.container.querySelector('.message-video-picture')!.getAttribute('style'), 'aspect-ratio: 0.5625;')
  await f.render(false)
  assert.equal(f.container.querySelector('video'), null)
  assert.ok(f.pauses() > 0)
  await f.render()
  assert.equal(f.requests.length, 2, '重新打开时重新签发播放地址')
})

test('file video supports manual retry and renews a broken playback address only once automatically', async t => {
  const f = await fixture(t)
  f.respond(async () => { throw new Error('missing') })
  await f.render()
  assert.match(f.container.querySelector('[role="alert"]')!.textContent!, /video.unavailable/)
  f.respond(async () => ({ url: 'http://localhost/retry.mp4' }))
  await click(f.container.querySelector('button')!)
  assert.ok(f.container.querySelector('video'))
  const previous = f.container.querySelector('video')
  await React.act(async () => { f.container.querySelector('video')!.dispatchEvent(new window.Event('error')) })
  assert.equal(f.requests.length, 3)
  assert.notEqual(f.container.querySelector('video'), previous, '即使重试返回相同地址也重新加载媒体')
  await React.act(async () => { f.container.querySelector('video')!.dispatchEvent(new window.Event('error')) })
  assert.equal(f.requests.length, 3)
  assert.match(f.container.querySelector('[role="alert"]')!.textContent!, /video.unavailable/)
  const download = f.container.querySelector('[aria-label="video.save"]')!
  assert.ok(download, '不支持解码的视频仍可下载原文件')
  assert.equal(download.textContent, '')
  assert.ok(download.querySelector('svg'))
})

test('switching files discards late video addresses from the old source', async t => {
  const f = await fixture(t)
  let finish!: (value: { url: string }) => void
  f.respond(async () => new Promise(resolve => { finish = resolve }))
  await f.render()
  f.respond(async () => ({ url: 'http://localhost/current.mp4' }))
  await f.render(true, 'current', '/other/current.mp4')
  await React.act(async () => { finish({ url: 'http://localhost/old.mp4' }) })
  assert.equal(f.container.querySelector('video')!.src, 'http://localhost/current.mp4')
  assert.deepEqual(f.requests.at(-1), { sessionId: 'current', path: '/other/current.mp4' })
})

test('file video delegates its original source to native streaming save without fetching bytes in the renderer', async t => {
  const f = await fixture(t)
  await f.render()
  await click(f.container.querySelector('[data-download]')!)
  assert.equal(f.saved.length, 1)
  assert.equal(f.saved[0]!.sessionId, 'original')
  assert.equal(f.saved[0]!.path, path)
  assert.match(f.saved[0]!.downloadId, /^[0-9a-f-]{36}$/)
  assert.equal(f.requests.length, 1)
})

test('remote video never bypasses the host authenticated file transport', async t => {
  const f = await fixture(t)
  f.remote()
  await f.render()
  assert.equal(f.requests.length, 0)
  assert.equal(f.container.querySelector('video'), null)
  assert.match(f.container.querySelector('[role="alert"]')!.textContent!, /video.unavailable/)
})
