/**
 * [INPUT]: 视频生成记录、真实 React DOM、限时文件读取与宿主流式保存替身。
 * [OUTPUT]: 验证安全提取、比例纠正、同文件结果更新不重挂播放器、完整长结果播放、历史重开和会话隔离。
 * [POS]: 对话视频预览回归，不调用视频生成模型。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
import { test, type TestContext } from 'node:test'
import assert from 'node:assert/strict'
import * as React from 'react'
import type { ToolCallView } from '../src/entities/tool-call/types.ts'
import { generatedVideo, isPendingVideoGeneration, isVideoGeneration } from '../src/features/sessions/generated-video.ts'
import { createSourceLoader, fakeTranslation } from './helpers/load-source.ts'
import { createMarkdownDom } from './helpers/markdown-dom.ts'

const path = '.monkeyai/media/generated/clip.mp4'
const output = JSON.stringify({ source_path: path, mime_type: 'video/mp4', width: 1920, height: 1080, duration_ms: 5200 })
const call: ToolCallView = { id: 'video', name: 'mcp__monkeyai-media__media_generate_video', title: '生成视频', status: 'completed', output }

test('only successful video generation calls and safe generated-video files qualify for inline playback', () => {
  assert.equal(isVideoGeneration(call), true)
  assert.equal(isVideoGeneration({ ...call, name: 'media_generate_video' }), true)
  assert.equal(isVideoGeneration({ ...call, name: 'mcp__design__media_generate_video' }), true)
  for (const name of ['Read', 'media_generate_image']) assert.equal(isVideoGeneration({ ...call, name }), false)
  for (const status of ['pending', 'in_progress', 'failed'] as const) assert.equal(isVideoGeneration({ ...call, status }), false)
  assert.equal(isPendingVideoGeneration({ ...call, status: 'in_progress', output: undefined }), true)
  assert.equal(isPendingVideoGeneration(call), false)
  assert.equal(isVideoGeneration(undefined), false)
  assert.deepEqual(generatedVideo(output), { path, width: 1920, height: 1080, durationMs: 5200 })
  for (const value of ['null', '[]', 'true', '{', '{}', JSON.stringify({ source_path: path, mime_type: 'text/html' })]) assert.equal(generatedVideo(value), undefined)
  for (const invalid of ['../secret.mp4', '/tmp/clip.mp4', 'https://example.test/clip.mp4', '.monkeyai/media/generated/../secret.mp4', '.monkeyai/media/generated/clip.mp4?x=1', '.monkeyai/media/generated/clip.html', '.monkeyai/media/generated/clip.png']) {
    assert.equal(generatedVideo(JSON.stringify({ source_path: invalid })), undefined)
  }
  assert.deepEqual(generatedVideo(JSON.stringify({ source_path: path, width: -1, height: '1080', duration_ms: 0 })), { path, width: undefined, height: undefined, durationMs: undefined })
  assert.equal(generatedVideo(JSON.stringify({ source_path: path.replace('.mp4', '.webm'), mime_type: 'video/webm' }))?.path.endsWith('.webm'), true)
  assert.equal(generatedVideo(JSON.stringify({ content: [{ type: 'text', text: output }] }))?.path, path)
  assert.equal(generatedVideo(JSON.stringify({ source_path: '.monkeyai/design/canvas/assets/videos/clip.mp4', mime_type: 'video/mp4' }))?.path, '.monkeyai/design/canvas/assets/videos/clip.mp4')
})

async function fixture(t: TestContext, kind = 'electron') {
  const dom = createMarkdownDom()
  t.mock.method(globalThis, 'fetch', async (_url: unknown, options: RequestInit) => {
    assert.equal(options.method, 'HEAD', '界面只读取元数据，不读取原文件字节')
    return new Response(null, { headers: { ETag: 'original' } })
  })
  t.mock.method(window.HTMLMediaElement.prototype, 'pause', () => {})
  t.mock.method(window.HTMLMediaElement.prototype, 'load', () => {})
  const { createRoot } = await import('react-dom/client')
  const requests: { method: string; params: { sessionId: string; path: string; purpose?: string } }[] = []
  const saved: { sessionId: string; path: string; downloadId: string }[] = []
  const cancelled: string[] = []
  let responder = async (_params: { sessionId: string; path: string }): Promise<{ url: string }> => ({ url: `http://localhost/files/video-${requests.length}.mp4` })
  let fullOutput = async () => output
  let saveVideo = async (sessionId: string, path: string, downloadId: string): Promise<{ saved: boolean }> => { saved.push({ sessionId, path, downloadId }); return { saved: true } }
  const loader = createSourceLoader({
    '@hugeicons/react': { HugeiconsIcon: () => null },
    '@hugeicons/core-free-icons': {},
    cn: { cn: (...classes: unknown[]) => classes.filter(Boolean).join(' ') },
    'react-i18next': fakeTranslation(),
    '@/services/acp': { connect: async () => ({ request: async (method: string, params: { sessionId: string; path: string }) => { requests.push({ method, params }); return responder(params) } }) },
    '@/services/acp/files': { clientFiles: { isRemote: () => false } },
    '@/entities/tool-call/output': { fetchToolOutput: (..._args: unknown[]) => fullOutput() },
    '@/services/host': { host: { kind, saveWorkspaceVideo: (...args: [string, string, string]) => saveVideo(...args), cancelWorkspaceVideo: async (id: string) => { cancelled.push(id) } } },
  })
  const { GeneratedVideo } = loader.load(loader.source('features/sessions/GeneratedVideo.tsx')) as { GeneratedVideo: React.ComponentType<{ sessionId: string; call: ToolCallView }> }
  const container = document.createElement('div')
  document.body.append(container)
  const root = createRoot(container)
  t.after(async () => { await React.act(async () => root.unmount()); container.remove(); dom.close() })
  return {
    dom, container, requests, saved, cancelled,
    render: (sessionId = 'source', value = call) => React.act(async () => root.render(React.createElement(GeneratedVideo, { sessionId, call: value }))),
    remove: () => React.act(async () => root.render(null)),
    respond: (fn: typeof responder) => { responder = fn },
    fullOutput: (fn: typeof fullOutput) => { fullOutput = fn },
    saveVideo: (fn: typeof saveVideo) => { saveVideo = fn },
  }
}

const button = (container: HTMLElement, key: string) => [...container.querySelectorAll('button')].find(element => element.getAttribute('aria-label') === key || element.textContent === key)!
const click = (element: HTMLElement) => React.act(async () => element.click())

test('conversation video loads on visibility with custom controls and no autoplay, and history reopening renews its link', async t => {
  const f = await fixture(t)
  await f.render()
  assert.equal(f.requests.length, 0, '屏幕外的历史视频不预读')
  await f.dom.reveal()
  const video = f.container.querySelector('video')!
  assert.ok(video)
  assert.equal(video.controls, false, '不再使用浏览器直角默认菜单')
  assert.ok(f.container.querySelector('[aria-label="video.more"]'))
  const download = button(f.container, 'video.save')
  assert.equal(download.textContent, '', '底栏下载入口只显示图标')
  assert.ok(download.querySelector('svg'))
  assert.equal(download.title, 'video.save')
  assert.ok(f.container.querySelector('[aria-label="视频播放控制"]'))
  assert.equal(video.playsInline, true)
  assert.equal(video.autoplay, false)
  assert.equal(video.preload, 'metadata')
  assert.equal(f.container.querySelector('.message-video-picture')?.getAttribute('style'), 'aspect-ratio: 1.7777777777777777;')
  assert.deepEqual(f.requests, [{ method: '_monkeyai/workspace/link', params: { sessionId: 'source', path } }])
  await f.render()
  assert.equal(f.container.querySelector('video'), video, '后续正文刷新不打断播放')
  await f.remove()
  await f.render()
  await f.dom.reveal()
  assert.equal(f.requests.length, 2)
  assert.notEqual(f.container.querySelector('video')?.src, video.src, '历史记录保存路径而非过期播放地址')
})

test('video card width follows supplied and intrinsic aspect ratios without retaining a previous result', async t => {
  const f = await fixture(t)
  for (const [index, dimensions] of [{ width: 1920, height: 1080 }, { width: 720, height: 1280 }, { width: 1000, height: 1000 }, {}].entries()) {
    await f.render('source', { ...call, output: JSON.stringify({ source_path: path.replace('.mp4', `-${index}.mp4`), ...dimensions }) })
    const card = f.container.querySelector<HTMLElement>('.message-video')!
    assert.equal(card.style.getPropertyValue('--message-video-aspect'), String('width' in dimensions ? dimensions.width! / dimensions.height! : 16 / 9))
    await f.dom.reveal()
    const video = f.container.querySelector('video')!
    Object.defineProperties(video, { videoWidth: { value: 720 }, videoHeight: { value: 1280 } })
    await React.act(async () => { video.dispatchEvent(new window.Event('loadedmetadata')) })
    assert.equal(card.style.getPropertyValue('--message-video-aspect'), '0.5625', '真实尺寸同时纠正卡片外框和画面比例')
    assert.equal(f.container.querySelector<HTMLElement>('.message-video-picture')!.style.aspectRatio, '0.5625')
  }
})

test('updating metadata for the same generated file does not replace or reload the playing video', async t => {
  const f = await fixture(t)
  await f.render(); await f.dom.reveal()
  const video = f.container.querySelector('video')!
  await React.act(async () => { video.currentTime = 2.5; video.muted = true })
  const source = video.src
  await f.render('source', { ...call, output: JSON.stringify({ source_path: path, mime_type: 'video/mp4', width: 720, height: 1280, duration_ms: 10144, usage: { tokens: 100 } }), outputTruncated: false })
  assert.equal(f.container.querySelector('video'), video, '同一文件的结果补全不能卸载正在播放的视频')
  assert.equal(video.src, source)
  assert.equal(video.currentTime, 2.5)
  assert.equal(video.muted, true)
  assert.equal(f.requests.length, 1, '元数据变化不重新签发地址')
  await f.render('source', { ...call, output: JSON.stringify({ source_path: '.monkeyai/media/generated/another.mp4' }) })
  await f.dom.reveal()
  assert.notEqual(f.container.querySelector('video'), video, '换成不同文件才重建播放器')
  assert.equal(f.requests.length, 2)
})

test('late full-output reads cannot replace a newer result from the same video call', async t => {
  const f = await fixture(t)
  let finish!: (value: string) => void
  f.fullOutput(async () => new Promise(resolve => { finish = resolve }))
  await f.render('source', { ...call, output: 'old truncated preview', outputTruncated: true })
  await f.dom.reveal()
  const currentPath = '.monkeyai/media/generated/current.mp4'
  f.fullOutput(async () => JSON.stringify({ source_path: currentPath }))
  await f.render('source', { ...call, output: 'new truncated preview', outputTruncated: true })
  await f.dom.reveal()
  const video = f.container.querySelector('video')!
  assert.ok(video)
  assert.equal(f.requests[0]!.params.path, currentPath)
  await React.act(async () => { finish(output) })
  assert.equal(f.container.querySelector('video'), video)
  assert.equal(f.requests.length, 1)
})

test('link failures keep a retryable video card and playback errors renew the link only once automatically', async t => {
  const f = await fixture(t)
  f.respond(async () => { throw new Error('file_not_found') })
  await f.render()
  await f.dom.reveal()
  assert.match(f.container.querySelector('[role="alert"]')?.textContent ?? '', /video.missing/)
  assert.equal(f.container.querySelector('video'), null)
  f.respond(async () => ({ url: `http://localhost/files/retry-${f.requests.length}.mp4` }))
  await click(button(f.container, 'session.retry'))
  assert.ok(f.container.querySelector('video'))
  await React.act(async () => { f.container.querySelector('video')!.dispatchEvent(new window.Event('error')) })
  assert.equal(f.requests.length, 3)
  await React.act(async () => { f.container.querySelector('video')!.dispatchEvent(new window.Event('error')) })
  assert.equal(f.requests.length, 3, '编码不支持等错误不无限续签')
  assert.match(f.container.querySelector('[role="alert"]')?.textContent ?? '', /video.unavailable/)
  assert.equal(button(f.container, 'video.save').disabled, false, '播放失败仍可下载原件')
})

test('truncated history outputs are read without expanding tool details and invalid full results do not grant file access', async t => {
  const f = await fixture(t)
  let reads = 0
  f.fullOutput(async () => { reads++; return output })
  await f.render('history', { ...call, output: '{"source_path":', outputTruncated: true })
  assert.equal(reads, 0)
  await f.dom.reveal()
  assert.equal(reads, 1)
  assert.ok(f.container.querySelector('video'))
  assert.equal(f.requests.length, 1, '读取全文不重复取址')
  assert.equal(f.requests[0]!.params.sessionId, 'history')
  await f.remove()
  f.fullOutput(async () => JSON.stringify({ source_path: '../secret.mp4' }))
  await f.render('history', { ...call, output: '{"source_path":', outputTruncated: true })
  await f.dom.reveal()
  assert.equal(f.requests.length, 1)
  assert.equal(f.container.querySelector('video'), null)
})

test('video metadata beyond the old engine preview limit remains playable, including runtime-truncated history', async t => {
  const f = await fixture(t)
  for (const size of [800, 65_000]) {
    const full = JSON.stringify({ generation_parameters: { model: 'm'.repeat(size) }, source_path: path, mime_type: 'video/mp4', width: 1280, height: 720, duration_ms: 5184 })
    const truncated = full.length > 64_000
    let reads = 0
    f.fullOutput(async () => { reads++; return full })
    await f.render('history', { ...call, output: truncated ? full.slice(0, 64_000) : full, outputTruncated: truncated })
    await f.dom.reveal()
    assert.ok(f.container.querySelector('video'), '较长的模型参数不能让成功视频消失')
    assert.equal(reads, truncated ? 1 : 0)
    assert.equal(f.requests.at(-1)?.params.path, path)
    assert.equal(button(f.container, 'video.save').disabled, false)
    await f.remove()
  }
})

test('late video links cannot leak into a different source session', async t => {
  const f = await fixture(t)
  let resolve!: (value: { url: string }) => void
  f.respond(() => new Promise(accept => { resolve = accept }))
  await f.render('old')
  await f.dom.reveal()
  f.respond(async () => ({ url: 'http://localhost/files/new.mp4' }))
  await f.render('new')
  await f.dom.reveal()
  assert.equal(f.container.querySelector('video')?.src, 'http://localhost/files/new.mp4')
  await React.act(async () => resolve({ url: 'http://localhost/files/old.mp4' }))
  assert.equal(f.container.querySelector('video')?.src, 'http://localhost/files/new.mp4')
})

test('downloads delegate the source session and path to native streaming save without reading the file in the renderer', async t => {
  const f = await fixture(t)
  await f.render()
  await f.dom.reveal()
  await click(button(f.container, 'video.save'))
  assert.equal(f.requests.length, 1, '下载由宿主重新签发地址，不复用界面播放地址')
  assert.equal(f.saved.length, 1)
  assert.equal(f.saved[0]!.sessionId, 'source')
  assert.equal(f.saved[0]!.path, path)
  assert.match(f.saved[0]!.downloadId, /^[0-9a-f-]{36}$/)
  f.saveVideo(async () => { throw new Error('save_failed') })
  await click(button(f.container, 'video.save'))
  assert.match(f.container.querySelector('[role="alert"]')?.textContent ?? '', /video.saveFailed/)
  assert.equal(button(f.container, 'video.save').disabled, false)
})

test('browser downloads stream through a fresh download grant without creating an in-memory file copy', async t => {
  const f = await fixture(t, 'browser')
  let clicked = false
  t.mock.method(URL, 'createObjectURL', () => { assert.fail('不应创建整文件 Blob') })
  t.mock.method(window.HTMLAnchorElement.prototype, 'click', function (this: HTMLAnchorElement) {
    clicked = true
    assert.equal(this.download, 'clip.mp4')
    assert.equal(this.href, 'http://localhost/files/video-2.mp4')
    assert.equal(this.rel, 'noreferrer')
    assert.equal(this.isConnected, true)
  })
  await f.render()
  await f.dom.reveal()
  await click(button(f.container, 'video.save'))
  assert.equal(clicked, true)
  assert.deepEqual(f.requests.at(-1)?.params, { sessionId: 'source', path, purpose: 'download' })
  assert.equal(f.container.querySelector('a'), null)
})

test('changing the source session cancels a pending download without saving stale bytes or showing a false error', async t => {
  const f = await fixture(t)
  let finish!: (result: { saved: boolean }) => void
  let downloadId: string | undefined
  f.saveVideo(async (_sessionId, _path, id) => {
    downloadId = id
    return new Promise(resolve => { finish = resolve })
  })
  await f.render('old')
  await f.dom.reveal()
  await click(button(f.container, 'video.save'))
  assert.equal(button(f.container, 'video.saving').disabled, true)
  await f.render('new')
  assert.deepEqual(f.cancelled, [downloadId])
  await React.act(async () => finish({ saved: true }))
  assert.deepEqual(f.saved, [])
  assert.equal(f.container.querySelector('[role="alert"]'), null)
  assert.equal(button(f.container, 'video.save').disabled, false)
})

test('failed truncated-output reads can be retried without opening the execution process', async t => {
  const f = await fixture(t)
  f.fullOutput(async () => { throw new Error('disconnected') })
  await f.render('history', { ...call, output: '{', outputTruncated: true })
  await f.dom.reveal()
  assert.match(f.container.querySelector('[role="alert"]')?.textContent ?? '', /video.unavailable/)
  f.fullOutput(async () => output)
  await click(button(f.container, 'session.retry'))
  assert.ok(f.container.querySelector('video'))
  assert.equal(f.requests.length, 1)
})
