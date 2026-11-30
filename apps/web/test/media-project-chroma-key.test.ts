/**
 * [INPUT]: 加载媒体工程实现与真实桌面词表，在 DOM 中执行剪辑操作。
 * [OUTPUT]: 验证色键采样、参数与实时预览。
 * [POS]: 检查工程草稿和播放预览与用户操作的一致性。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
import { before, test } from 'node:test'
import { setColorField } from './helpers/color-field.ts'
import assert from 'node:assert/strict'
import { createRequire } from 'node:module'
import * as React from 'react'
import type { MediaProjectTrack } from '@monkeyai/protocol'
import { createSourceLoader, initTestI18n } from './helpers/load-source.ts'
import { createMarkdownDom } from './helpers/markdown-dom.ts'

before(async () => { await initTestI18n('zh-CN') })

const loader = createSourceLoader({})
const { DEFAULT_MEDIA_PROJECT_CHROMA_KEY: defaults, MEDIA_PROJECT_KEY_COLORS, mediaProjectKeyHex, mediaProjectKeyColor } = loader.load(loader.source('features/design-canvas/media-project-chroma-key.ts')) as any
const { mediaProjectEffectGrading, hasMediaProjectEffects } = loader.load(loader.source('features/design-canvas/media-project-effects.ts')) as any

test('色键使用原版默认值、四预设与独立归一化参数，零值不回退', () => {
  assert.deepEqual(defaults, { enabled: false, keyColor: { r: 0, g: 1, b: 0 }, tolerance: .3, edgeSoftness: .1, spillSuppression: .5 })
  assert.deepEqual(MEDIA_PROJECT_KEY_COLORS.map((item: any) => mediaProjectKeyHex(item.keyColor)), ['#00ff00', '#0000ff', '#ff00ff', '#00ffff'])
  assert.equal(mediaProjectKeyHex(mediaProjectKeyColor('#1234ab')), '#1234ab')
  const key = { ...defaults, enabled: true, tolerance: 0, edgeSoftness: 0, spillSuppression: 0 }
  assert.equal(hasMediaProjectEffects(undefined, undefined, key), true)
  assert.deepEqual(mediaProjectEffectGrading(undefined, undefined, key).extras, { fxKeyEnabled: 1, fxKeyR: 0, fxKeyG: 1, fxKeyB: 0, fxKeyTolerance: 0, fxKeySoftness: 0, fxKeySpill: 0 })
  assert.equal(hasMediaProjectEffects(undefined, undefined, defaults), false)
  assert.deepEqual(mediaProjectEffectGrading(undefined, undefined, defaults).extras, {})
})

test('复用GPU渲染器时每帧重置色键通道，不把上一片段的抠色带到其它素材', () => {
  const values = new Map<string, number>()
  const gl = new Proxy({
    MAX_VIEWPORT_DIMS: 'viewport', NO_ERROR: 0,
    getParameter: (name: string) => name === 'viewport' ? [4096, 4096] : 4096,
    getShaderParameter: () => true, getProgramParameter: () => true, isContextLost: () => false, getError: () => 0, getExtension: () => null,
    getUniformLocation: (_program: unknown, name: string) => name,
    uniform1f: (name: string, value: number) => values.set(name, value),
    uniform1i: (name: string, value: number) => values.set(name, value),
  }, { get: (target, key) => key in target ? Reflect.get(target, key) : () => ({}) })
  const { ColorGradingRenderer } = loader.load(loader.source('features/design-canvas/color-grading-renderer.ts')) as any
  const canvas = { width: 160, height: 100, getContext: (_kind: string, options: any) => { assert.equal(options.alpha, true); return gl } }
  const renderer = new ColorGradingRenderer(canvas, { preserveAlpha: true })
  const first = mediaProjectEffectGrading(undefined, undefined, { ...defaults, enabled: true, keyColor: { r: 1, g: 0, b: 0 }, tolerance: 0 })
  renderer.render({}, 160, 100, first.grading, 0, Infinity, first.extras)
  assert.equal(values.get('fxKeyEnabled'), 1); assert.equal(values.get('fxKeyTolerance'), 0); assert.equal(values.get('fxKeyR'), 1)
  const next = mediaProjectEffectGrading(undefined)
  renderer.render({}, 160, 100, next.grading, 0, Infinity, next.extras)
  assert.equal(values.get('fxKeyEnabled'), 0); assert.equal(values.get('fxKeyR'), 0)
  renderer.dispose()
})

test('色键实际更新预览通道，支持自选颜色、预设、重置、撤销及保存，停用保留设置', async t => {
  const dom = createMarkdownDom()
  const { createRoot } = createRequire(import.meta.url)('react-dom/client')
  const previous = new Map<string, PropertyDescriptor | undefined>()
  const callbacks = new Map<number, FrameRequestCallback>(); let frameId = 0
  for (const [name, value] of Object.entries({ HTMLVideoElement: window.HTMLVideoElement, requestAnimationFrame: (fn: FrameRequestCallback) => { callbacks.set(++frameId, fn); return frameId }, cancelAnimationFrame: (id: number) => { callbacks.delete(id) } })) {
    previous.set(name, Object.getOwnPropertyDescriptor(globalThis, name)); Object.defineProperty(globalThis, name, { configurable: true, writable: true, value })
  }
  const rendered: any[] = []; let created = 0
  const sourceLoader = createSourceLoader({ '@hugeicons/react': { HugeiconsIcon: () => null }, '@hugeicons/core-free-icons': {}, '@/services/acp': { connect: async () => ({ request: async () => ({ url: 'https://media.local/key.png' }) }) }, './AudioClipWaveform': { AudioClipWaveform: () => null }, './color-grading-renderer': { ColorGradingRenderer: class {
    constructor() { created++ }
    render(_source: unknown, _width: number, _height: number, _grading: unknown, _time: number, _max: number, extras: unknown) { rendered.push(extras) }
    dispose() {}
  } } })
  const { MediaProjectEditor } = sourceLoader.load(sourceLoader.source('features/design-canvas/MediaProjectTools.tsx')) as any
  const host = document.createElement('div'); document.body.append(host)
  const root = createRoot(host)
  window.HTMLMediaElement.prototype.pause = () => {}
  let saved: MediaProjectTrack[] = []
  const clip = { id: 'image', kind: 'image', title: '绿幕', source: 'assets/images/key.png', startMs: 0, durationMs: 1000 }
  t.after(async () => { await React.act(async () => root.unmount()); for (const [name, descriptor] of previous) { if (descriptor) Object.defineProperty(globalThis, name, descriptor); else Reflect.deleteProperty(globalThis, name) } dom.close() })
  await React.act(async () => root.render(React.createElement(MediaProjectEditor, { sessionId: 'chroma', designPath: 'd', node: { id: 'p', type: 'media-project', projectKind: 'video', width: 320, height: 200, durationMs: 1000, tracks: [{ id: 'v', kind: 'video', name: '视频', clips: [clip] }] }, nodes: [], onClose() {}, onConfirm(tracks: MediaProjectTrack[]) { saved = tracks } })))
  const click = async (label: string) => React.act(async () => { const button = host.querySelector<HTMLButtonElement>(`[aria-label="${label}"]`) ?? [...host.querySelectorAll<HTMLButtonElement>('button')].find(item => item.textContent === label)!; button.click() })
  const change = async (label: string, value: string) => React.act(async () => { const input = host.querySelector<HTMLInputElement>(`[aria-label="${label}"]`)!; Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, 'value')!.set!.call(input, value); input.dispatchEvent(new window.Event('input', { bubbles: true })); input.dispatchEvent(new window.Event('change', { bubbles: true })) })
  await click('选择片段 绿幕')
  await React.act(async () => host.querySelector<HTMLButtonElement>('#adjust-tab-effects')!.click())
  await click('色键 / 绿幕')
  const image = host.querySelector<HTMLImageElement>('.media-project-media-window img')!
  Object.defineProperties(image, { naturalWidth: { value: 160 }, naturalHeight: { value: 100 }, complete: { value: true } })
  await click('启用色键')
  const paint = async () => React.act(async () => { const list = [...callbacks.values()]; callbacks.clear(); for (const callback of list) callback(1000) })
  await paint(); assert.equal(rendered.at(-1)?.fxKeyEnabled, 1)
  await change('色键容差', '0'); await paint(); assert.equal(rendered.at(-1)?.fxKeyTolerance, 0)
  await setColorField(host, '色键颜色', '#1234ab'); await paint(); assert.equal(rendered.at(-1)?.fxKeyR, 18 / 255)
  await click('色键蓝色'); await click('撤销'); await paint(); assert.equal(rendered.at(-1)?.fxKeyB, 171 / 255)
  await click('重做'); await click('保存')
  assert.deepEqual((saved[0]!.clips[0] as any).chromaKey, { ...defaults, enabled: true, tolerance: 0, keyColor: { r: 0, g: 0, b: 1 } })
  assert.equal(host.querySelector('.media-project-media-window img'), image); assert.equal(created, 1)
  await click('恢复色键默认值'); await click('撤销'); await click('停用色键'); await click('保存')
  assert.deepEqual((saved[0]!.clips[0] as any).chromaKey, { ...defaults, enabled: false, tolerance: 0, keyColor: { r: 0, g: 0, b: 1 } })
  assert.equal(host.querySelector('.media-project-media-window img'), image)
  assert.equal('chromaKey' in clip, false)
})
