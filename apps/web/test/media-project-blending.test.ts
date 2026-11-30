/**
 * [INPUT]: 读取媒体工程编辑器、真实桌面词表与可控的媒体数据。
 * [OUTPUT]: 核对属性编辑操作与底层轨道、预览和导出参数。
 * [POS]: 媒体工程的交互与数据契约回归。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
import test, { before } from 'node:test'
import assert from 'node:assert/strict'
import { createRequire } from 'node:module'
import * as React from 'react'
import type { MediaProjectCanvasNode, MediaProjectMediaClip, MediaProjectTrack } from '@monkeyai/protocol'
import { createSourceLoader, initTestI18n } from './helpers/load-source.ts'

before(async () => { await initTestI18n('zh-CN') })
import { createMarkdownDom } from './helpers/markdown-dom.ts'
import { createMediaProjectExportMock } from './helpers/media-project-export-mock.ts'

const loader = createSourceLoader({ '@hugeicons/react': { HugeiconsIcon: () => null }, '@hugeicons/core-free-icons': {}, '@/services/acp': { connect: async () => ({ request: async () => ({ url: 'https://media.local/fixture.png' }) }) }, './AudioClipWaveform': { AudioClipWaveform: () => null } })
const { MEDIA_PROJECT_BLEND_OPTIONS, mediaProjectBlend, hasMediaProjectBlend } = loader.load(loader.source('features/design-canvas/media-project-blending.ts')) as any

test('混合模式目录与原版12项一致，0%不回退到100%，普通模式映射source-over', () => {
  assert.deepEqual(MEDIA_PROJECT_BLEND_OPTIONS.map((item: any) => item.value), ['normal', 'multiply', 'screen', 'overlay', 'darken', 'lighten', 'color-dodge', 'color-burn', 'hard-light', 'soft-light', 'difference', 'exclusion'])
  assert.deepEqual(mediaProjectBlend({}), { mode: 'normal', opacity: 1, operation: 'source-over' })
  assert.deepEqual(mediaProjectBlend({ blendMode: 'multiply', blendOpacity: 0 }), { mode: 'multiply', opacity: 0, operation: 'multiply' })
  assert.equal(hasMediaProjectBlend({ blendMode: 'normal', blendOpacity: 100 }), false)
  assert.equal(hasMediaProjectBlend({ blendOpacity: 0 }), true)
})

test('混合控件实时作用于整层，支持撤销重做与保存，不重建素材元素', async t => {
  const dom = createMarkdownDom()
  const { createRoot } = createRequire(import.meta.url)('react-dom/client')
  const { MediaProjectEditor } = loader.load(loader.source('features/design-canvas/MediaProjectTools.tsx')) as any
  window.HTMLMediaElement.prototype.pause = () => {}
  const host = document.createElement('div'); document.body.append(host)
  const root = createRoot(host)
  let saved: MediaProjectTrack[] = []
  const clip = { id: 'top', kind: 'image', title: '上层', source: 'assets/images/top.png', startMs: 0, durationMs: 1000 }
  await React.act(async () => root.render(React.createElement(MediaProjectEditor, { sessionId: 'blend', designPath: 'd', node: { id: 'p', type: 'media-project', projectKind: 'video', width: 640, height: 360, tracks: [{ id: 'v', kind: 'video', name: '画面', clips: [clip] }] }, nodes: [], onClose() {}, onConfirm(tracks: MediaProjectTrack[]) { saved = tracks } })))
  t.after(async () => { await React.act(async () => root.unmount()); dom.close() })
  const click = async (label: string) => React.act(async () => { const button = host.querySelector<HTMLButtonElement>(`[aria-label="${label}"]`) ?? [...host.querySelectorAll<HTMLButtonElement>('button')].find(item => item.textContent === label)!; button.click() })
  await click('选择片段 上层')
  const image = host.querySelector('.media-project-player-stage img')
  await click('混合模式')
  const option = [...document.querySelectorAll<HTMLElement>('[role="option"]')].find(item => item.textContent === '正片叠底')!
  assert.ok(option)
  await React.act(async () => { option.dispatchEvent(new window.MouseEvent('pointerdown', { bubbles: true })); option.click() })
  const wrap = () => host.querySelector<HTMLElement>('.media-project-player-layer-wrap')!
  assert.equal(wrap().style.mixBlendMode, 'multiply')
  const input = host.querySelector<HTMLInputElement>('[aria-label="混合不透明度"]')!
  await React.act(async () => { Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, 'value')!.set!.call(input, '50'); input.dispatchEvent(new window.Event('input', { bubbles: true })) })
  assert.equal(wrap().style.opacity, '0.5')
  assert.equal(host.querySelector('.media-project-player-stage img'), image)
  await click('撤销'); assert.equal(wrap().style.opacity, '1'); assert.equal(wrap().style.mixBlendMode, 'multiply')
  await click('撤销'); assert.equal(wrap().style.mixBlendMode, 'normal')
  await click('重做'); await click('重做'); await click('保存')
  const persisted = saved[0]!.clips[0] as MediaProjectMediaClip
  assert.equal(persisted.blendMode, 'multiply'); assert.equal(persisted.blendOpacity, 50)
  assert.equal('blendMode' in clip, false)
})

test('文字先改混合透明度再选模式，保存规范化回显后仍可撤销', async t => {
  const dom = createMarkdownDom()
  const { createRoot } = createRequire(import.meta.url)('react-dom/client')
  const { MediaProjectEditor } = loader.load(loader.source('features/design-canvas/MediaProjectTools.tsx')) as any
  const host = document.createElement('div'); document.body.append(host)
  const root = createRoot(host)
  let node: MediaProjectCanvasNode = { id: 'text-project', type: 'media-project', projectKind: 'video', x: 0, y: 0, zIndex: 0, width: 640, height: 360, durationMs: 1000, tracks: [{ id: 't', kind: 'text', name: '文字', clips: [{ id: 'text', kind: 'text', text: 'HI', startMs: 0, durationMs: 1000, style: { fontFamily: 'Arial', fontSize: 48, fontWeight: 700, color: '#ffffff', textAlign: 'center', lineHeight: 1.2, letterSpacing: 0, opacity: 1 } }] }] }
  const render = () => root.render(React.createElement(MediaProjectEditor, { sessionId: 'text-blend', designPath: 'd', node, nodes: [], onClose() {}, onConfirm(tracks: MediaProjectTrack[]) {
    const canonical = tracks.map(track => ({ ...track, clips: track.clips.map(clip => clip.kind !== 'text' ? clip : { id: clip.id, kind: clip.kind, text: clip.text, startMs: clip.startMs, durationMs: clip.durationMs, style: clip.style, blendMode: clip.blendMode, blendOpacity: clip.blendOpacity }) }))
    node = { ...node, tracks: canonical }; render()
  } }))
  t.after(async () => { await React.act(async () => root.unmount()); dom.close() })
  await React.act(async () => render())
  const click = async (label: string) => React.act(async () => { const button = host.querySelector<HTMLButtonElement>(`[aria-label="${label}"]`) ?? [...host.querySelectorAll<HTMLButtonElement>('button')].find(item => item.textContent === label)!; button.click() })
  await click('选择片段 HI')
  const input = host.querySelector<HTMLInputElement>('[aria-label="混合不透明度"]')!
  await React.act(async () => { Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, 'value')!.set!.call(input, '50'); input.dispatchEvent(new window.Event('input', { bubbles: true })) })
  await click('混合模式')
  const option = [...document.querySelectorAll<HTMLElement>('[role="option"]')].find(item => item.textContent === '正片叠底')!
  await React.act(async () => { option.dispatchEvent(new window.MouseEvent('pointerdown', { bubbles: true })); option.click() })
  await click('保存')
  assert.equal(host.querySelector<HTMLButtonElement>('[aria-label="撤销"]')!.disabled, false)
  await click('撤销')
  const text = host.querySelector<HTMLElement>('.media-project-player-subtitle')!
  assert.equal(text.style.mixBlendMode, 'normal'); assert.equal(text.style.opacity, '0.5')
})

test('导出在透明场景中混合并最后铺底，文字以整层透明度合成而非逐笔混合', async t => {
  const dom = createMarkdownDom()
  const previous = new Map<string, PropertyDescriptor | undefined>()
  const install = (key: string, value: unknown) => { previous.set(key, Object.getOwnPropertyDescriptor(globalThis, key)); Object.defineProperty(globalThis, key, { configurable: true, writable: true, value }) }
  install('Image', window.Image); install('HTMLImageElement', window.HTMLImageElement)
  t.after(() => { for (const [key, value] of previous) { if (value) Object.defineProperty(globalThis, key, value); else Reflect.deleteProperty(globalThis, key) } dom.close() })
  Object.defineProperties(window.HTMLImageElement.prototype, { complete: { get: () => true }, naturalWidth: { get: () => 640 }, naturalHeight: { get: () => 360 } })
  const calls: { kind: string; operation: string; alpha: number; target: number; source?: string }[] = []
  let nextId = 0
  const contexts = new WeakMap<HTMLCanvasElement, any>()
  const options: CanvasRenderingContext2DSettings[] = []
  window.HTMLCanvasElement.prototype.getContext = function (this: HTMLCanvasElement, _kind: string, setting?: CanvasRenderingContext2DSettings) {
    if (contexts.has(this)) return contexts.get(this)
    const id = nextId++, stack: any[] = []
    options.push(setting ?? {})
    const ctx: any = { globalAlpha: 1, globalCompositeOperation: 'source-over', font: '', textAlign: 'left', textBaseline: 'middle', fillStyle: '',
      save() { stack.push({ globalAlpha: ctx.globalAlpha, globalCompositeOperation: ctx.globalCompositeOperation }) }, restore() { Object.assign(ctx, stack.pop()) }, translate() {}, rotate() {}, scale() {},
      measureText(text: string) { return { width: text.length * 20 } },
      clearRect() { calls.push({ kind: 'clear', operation: ctx.globalCompositeOperation, alpha: ctx.globalAlpha, target: id }) },
      fillRect() { calls.push({ kind: 'fill', operation: ctx.globalCompositeOperation, alpha: ctx.globalAlpha, target: id }) },
      fillText() { calls.push({ kind: 'text', operation: ctx.globalCompositeOperation, alpha: ctx.globalAlpha, target: id }) },
      strokeText() {},
      drawImage(source: HTMLImageElement | HTMLCanvasElement) { calls.push({ kind: 'draw', operation: ctx.globalCompositeOperation, alpha: ctx.globalAlpha, target: id, source: source instanceof window.HTMLImageElement ? source.src : 'canvas' }) },
    }
    contexts.set(this, ctx); return ctx
  } as never
  const mock = createMediaProjectExportMock()
  const exporter = createSourceLoader({ mediabunny: mock.bunny, '@/services/acp': { connect: async () => ({ request: async (_method: unknown, { path }: { path: string }) => ({ url: `https://media.local/${path}` }) }) } }).load(loader.source('features/design-canvas/media-project-export.ts')) as any
  const node: MediaProjectCanvasNode = { id: 'p', type: 'media-project', projectKind: 'video', x: 0, y: 0, zIndex: 0, width: 640, height: 360, durationMs: 100, tracks: [
    { id: 'base', kind: 'video', name: '底层', clips: [{ id: 'base', kind: 'image', source: 'assets/images/base.png', startMs: 0, durationMs: 100 }] },
    { id: 'top', kind: 'video', name: '上层', clips: [{ id: 'top', kind: 'image', source: 'assets/images/top.png', startMs: 0, durationMs: 100, blendMode: 'multiply', blendOpacity: 50, transform: { x: .5, y: .5, scaleX: 1, scaleY: 1, rotation: 0, fitMode: 'contain', opacity: .5 } }] },
    { id: 'text', kind: 'text', name: '文字', clips: [{ id: 'text', kind: 'text', text: 'HI', startMs: 0, durationMs: 100, blendMode: 'screen', blendOpacity: 50, style: { fontFamily: 'Arial', fontSize: 48, fontWeight: 700, color: '#ffffff', textAlign: 'center', lineHeight: 1.2, letterSpacing: 0, opacity: .5 } }] },
  ] }
  await exporter.exportMediaProjectVideo('s', 'd', node, 'mp4')
  assert.deepEqual(options.map(value => value.alpha), [false, true, true])
  const top = calls.find(call => call.source?.endsWith('/top.png'))!
  assert.equal(top.operation, 'multiply'); assert.equal(top.alpha, .25); assert.equal(top.target, 1)
  assert.ok(calls.filter(call => call.kind === 'text').every(call => call.alpha === 1 && call.target === 2))
  const text = calls.find(call => call.kind === 'draw' && call.source === 'canvas' && call.target === 1)!
  assert.equal(text.operation, 'screen'); assert.equal(text.alpha, .25)
  assert.ok(calls.some(call => call.kind === 'draw' && call.source === 'canvas' && call.target === 0 && call.operation === 'source-over' && call.alpha === 1))
  assert.ok(calls.findIndex(call => call.kind === 'clear' && call.target === 1) < calls.findIndex(call => call.kind === 'draw'))
})
