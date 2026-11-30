/**
 * [INPUT]: 加载工程转场与本地词表，在隔离的 DOM 中验证交互。
 * [OUTPUT]: 验证接缝上的转场行为、源画面或预览状态。
 * [POS]: 桌面多轨工程的转场回归。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
import { before, test, type TestContext } from 'node:test'
import assert from 'node:assert/strict'
import { createRequire } from 'node:module'
import * as React from 'react'
import { createSourceLoader, initTestI18n } from './helpers/load-source.ts'
import { createMarkdownDom } from './helpers/markdown-dom.ts'

before(async () => { await initTestI18n('zh-CN') })

type Capture = { url: string; times: number[]; options: { signal: AbortSignal; onFrame(index: number, url: string): void }; finish(): void }

function previewHarness(t: TestContext, holdFrames = false, failLinks = false) {
  const dom = createMarkdownDom()
  const { createRoot } = createRequire(import.meta.url)('react-dom/client')
  const captures: Capture[] = []
  const links: string[] = []
  const loader = createSourceLoader({
    './MediaProjectVisuals': { MediaProjectIcon: () => null, workspaceMediaLink: async (_session: string, path: string) => { links.push(path); return failLinks ? undefined : path } },
    './video-frame-source': { captureVideoFrames: async (url: string, times: number[], options: Capture['options']) => {
      let finish = () => {}
      const pending = holdFrames ? new Promise<void>(resolve => { finish = resolve }) : Promise.resolve()
      captures.push({ url, times, options, finish })
      await pending
      options.onFrame(0, `data:image/jpeg;base64,${url}-${times[0]}`)
    } },
  })
  const { MediaProjectTransitionPanel } = loader.load(loader.source('features/design-canvas/MediaProjectTransitionPanel.tsx')) as { MediaProjectTransitionPanel(props: Record<string, unknown>): React.ReactNode }
  const container = document.createElement('div')
  document.body.append(container)
  const root = createRoot(container)
  const props = { sessionId: 'transition-preview', designPath: 'design', disabled: false, reason: '', onSelect() {}, onDuration() {} }
  const render = async (extra: Record<string, unknown>) => { await React.act(async () => root.render(React.createElement(MediaProjectTransitionPanel, { ...props, ...extra }))) }
  t.after(async () => { await React.act(async () => root.unmount()); captures.forEach(capture => capture.finish()); dom.close() })
  return { container, render, captures, links }
}

const first = { id: 'a', kind: 'video', source: 'a.mp4', startMs: 0, durationMs: 4_000, sourceStartMs: 2_000 }
const second = { id: 'b', kind: 'video', source: 'b.mp4', startMs: 4_000, durationMs: 4_000, sourceStartMs: 8_000 }

test('转场目录共用两张裁剪边界帧，切换素材和裁剪位置时更新', async t => {
  const h = previewHarness(t)
  const pair = { outgoing: first, incoming: second }
  await h.render({ previewPair: pair })
  assert.deepEqual(h.links, ['design/a.mp4', 'design/b.mp4'])
  assert.deepEqual(h.captures.map(capture => capture.times), [[6_000 - .001], [8_000]])
  assert.equal(h.container.querySelectorAll('[data-preview-status="ready"]').length, 7)
  assert.equal(h.container.querySelectorAll('img').length, 14)
  await h.render({ previewPair: { ...pair }, transition: { kind: 'wipe', durationMs: 1_200 } })
  assert.equal(h.captures.length, 2, '切换转场、修改时长不重复取帧')
  const search = h.container.querySelector<HTMLInputElement>('[aria-label="搜索转场"]')!
  const setter = Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, 'value')!.set!
  await React.act(async () => { setter.call(search, '擦除'); search.dispatchEvent(new window.Event('input', { bubbles: true })) })
  assert.equal(h.container.querySelectorAll('img').length, 2)
  assert.equal(h.captures.length, 2, '搜索不重复解码')
  await h.render({ previewPair: { outgoing: { ...first, durationMs: 2_000 }, incoming: { ...second, sourceStartMs: 9_000 } } })
  assert.deepEqual(h.captures.slice(-2).map(capture => capture.times), [[4_000 - .001], [9_000]])
  const image = { ...second, kind: 'image', source: 'scene.png' }
  await h.render({ previewPair: { outgoing: { ...first, kind: 'image', source: 'previous.png' }, incoming: image } })
  assert.equal(h.captures.length, 4, '图片直接用真实素材，不走视频取帧')
  assert.deepEqual([...h.container.querySelectorAll('img')].map(image => image.getAttribute('src')), ['design/previous.png', 'design/scene.png'])
  await React.act(async () => h.container.querySelector('img')!.dispatchEvent(new window.Event('error')))
  assert.equal(h.container.querySelectorAll('img').length, 0)
  assert.match(h.container.textContent ?? '', /预览不可用/)
  await h.render({ previewPair: undefined })
  assert.equal(h.container.querySelectorAll('img').length, 0)
  assert.match(h.container.textContent ?? '', /添加相邻片段预览/)
})

test('切换片段取消旧取帧，晚到的结果不会覆盖新预览', async t => {
  const h = previewHarness(t, true)
  await h.render({ previewPair: { outgoing: first, incoming: second } })
  assert.equal(h.container.querySelectorAll('[data-preview-status="loading"]').length, 7)
  await h.render({ previewPair: { outgoing: { ...first, kind: 'image', source: 'new-a.png' }, incoming: { ...second, kind: 'image', source: 'new-b.png' } } })
  assert.ok(h.captures.every(capture => capture.options.signal.aborted))
  await React.act(async () => h.captures.forEach(capture => capture.finish()))
  const sources = [...h.container.querySelectorAll('img')].map(image => image.getAttribute('src'))
  assert.equal(sources.length, 14)
  assert.deepEqual([...new Set(sources)], ['design/new-a.png', 'design/new-b.png'])
})

test('读取素材失败显示不可用，不回退到固定示意图', async t => {
  const h = previewHarness(t, false, true)
  await h.render({ previewPair: { outgoing: first, incoming: second } })
  assert.equal(h.container.querySelectorAll('[data-preview-status="error"]').length, 7)
  assert.equal(h.container.querySelectorAll('img').length, 0)
})
