/**
 * [INPUT]: 加载媒体工程实现与真实桌面词表，在 DOM 中执行剪辑操作。
 * [OUTPUT]: 验证蒙版几何、透明度与预览。
 * [POS]: 检查工程草稿和播放预览与用户操作的一致性。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
import { before, test } from 'node:test'
import assert from 'node:assert/strict'
import { createRequire } from 'node:module'
import * as React from 'react'
import type { MediaProjectTrack } from '@monkeyai/protocol'
import { createSourceLoader, initTestI18n } from './helpers/load-source.ts'
import { createMarkdownDom } from './helpers/markdown-dom.ts'

before(async () => { await initTestI18n('zh-CN') })

const loader = createSourceLoader({})
const { createMediaProjectMask, expandMediaProjectMaskAlpha } = loader.load(loader.source('features/design-canvas/media-project-masks.ts')) as any

test('基础蒙版保留原版三种形状的独立默认坐标', () => {
  assert.deepEqual(createMediaProjectMask('rectangle', 'r'), { id: 'r', shape: 'rectangle', points: [{ x: .25, y: .25 }, { x: .75, y: .75 }], feathering: 0, expansion: 0, opacity: 1, inverted: false })
  assert.deepEqual(createMediaProjectMask('ellipse', 'e').points, [{ x: .5, y: .5 }, { x: .75, y: .75 }])
  assert.deepEqual(createMediaProjectMask('polygon', 'p').points, [{ x: .5, y: .2 }, { x: .8, y: .5 }, { x: .5, y: .8 }, { x: .2, y: .5 }])
  const first = createMediaProjectMask('rectangle', 'a'); first.points[0].x = 0
  assert.equal(createMediaProjectMask('rectangle', 'b').points[0].x, .25)
})

test('线性复杂度扩展与原版圆盘逐像素结果一致，包括128边界与非整数半径', () => {
  let random = 19
  for (const width of [1, 3, 8]) for (const height of [1, 4, 7]) for (const radius of [-3, -1.5, -1, 0, 1, 1.5, 3]) {
    const input = new Uint8ClampedArray(width * height * 4)
    for (let i = 0; i < input.length; i += 4) { random = (random * 1664525 + 1013904223) >>> 0; input[i] = 255; input[i + 3] = [0, 64, 128, 192, 255][random % 5]! }
    const expected = input.slice(), actual = input.slice()
    if (radius !== 0) for (let y = 0; y < height; y++) for (let x = 0; x < width; x++) {
      let found = false
      for (let sy = 0; sy < height; sy++) for (let sx = 0; sx < width; sx++) if ((sx - x) ** 2 + (sy - y) ** 2 <= radius * radius && (radius > 0 ? input[(sy * width + sx) * 4 + 3]! > 128 : input[(sy * width + sx) * 4 + 3]! < 128)) found = true
      if (found) expected[(y * width + x) * 4 + 3] = radius > 0 ? 255 : 0
    }
    expandMediaProjectMaskAlpha(actual, width, height, radius)
    assert.deepEqual(actual, expected, `${width}×${height}, r=${radius}`)
  }
  const opaque = new Uint8ClampedArray(4 * 4 * 4).fill(255)
  expandMediaProjectMaskAlpha(opaque, 4, 4, -100)
  assert.ok(opaque.every(value => value === 255), '原版忽略画布外像素，不凭空收缩整幅白色蒙版')
})

test('GPU蒙版复用纹理、限制缓存并清除上一片段状态', () => {
  const values = new Map<string, number>(); let rasters = 0, deleted = 0
  const gl = new Proxy({ MAX_VIEWPORT_DIMS: 'viewport', NO_ERROR: 0,
    getParameter: (key: string) => key === 'viewport' ? [4096, 4096] : 4096,
    getShaderParameter: () => true, getProgramParameter: () => true, isContextLost: () => false, getError: () => 0, getExtension: () => null,
    getUniformLocation: (_program: unknown, key: string) => key,
    uniform1i: (key: string, value: number) => values.set(key, value), deleteTexture: () => { deleted++ },
  }, { get: (target, key) => key in target ? Reflect.get(target, key) : () => ({}) })
  const mock = createSourceLoader({ './media-project-masks': { MediaProjectMaskRasterizer: class { render() { rasters++; return {} } dispose() {} } } })
  const { ColorGradingRenderer } = mock.load(mock.source('features/design-canvas/color-grading-renderer.ts')) as any
  const { DEFAULT_COLOR_GRADING } = mock.load(mock.source('features/design-canvas/color-grading.ts')) as any
  const renderer = new ColorGradingRenderer({ width: 160, height: 100, getContext: () => gl }, { preserveAlpha: true })
  const masks = [createMediaProjectMask('rectangle', 'r')]
  const render = (value?: unknown) => renderer.render({}, 160, 100, DEFAULT_COLOR_GRADING, 0, Infinity, {}, value)
  render(masks); render(masks); assert.equal(rasters, 1); assert.equal(values.get('useMask'), 1)
  render(); assert.equal(values.get('useMask'), 0)
  render(masks); assert.equal(rasters, 1)
  for (const opacity of [.1, .2, .3, .4, .5]) render([{ ...masks[0], opacity }])
  assert.ok(deleted >= 2); renderer.dispose()
})

test('蒙版几何与透明度实际进入预览，增删复制、反转及保存可撤销，不重挂素材', async t => {
  const dom = createMarkdownDom()
  const { createRoot } = createRequire(import.meta.url)('react-dom/client')
  const previous = new Map<string, PropertyDescriptor | undefined>(), callbacks = new Map<number, FrameRequestCallback>()
  let frameId = 0, created = 0, latest: any[] = [], saved: MediaProjectTrack[] = []
  for (const [name, value] of Object.entries({ HTMLVideoElement: window.HTMLVideoElement, requestAnimationFrame: (callback: FrameRequestCallback) => { callbacks.set(++frameId, callback); return frameId }, cancelAnimationFrame: (id: number) => callbacks.delete(id) })) { previous.set(name, Object.getOwnPropertyDescriptor(globalThis, name)); Object.defineProperty(globalThis, name, { configurable: true, writable: true, value }) }
  const source = createSourceLoader({ '@hugeicons/react': { HugeiconsIcon: () => null }, '@hugeicons/core-free-icons': {}, '@/services/acp': { connect: async () => ({ request: async () => ({ url: 'https://media.local/mask.png' }) }) }, './AudioClipWaveform': { AudioClipWaveform: () => null }, './color-grading-renderer': { ColorGradingRenderer: class { constructor() { created++ } render(...args: any[]) { latest = args[7] } dispose() {} } } })
  const { MediaProjectEditor } = source.load(source.source('features/design-canvas/MediaProjectTools.tsx')) as any
  const host = document.createElement('div'); document.body.append(host)
  const root = createRoot(host)
  window.HTMLMediaElement.prototype.pause = () => {}
  const clip = { id: 'image', kind: 'image', title: '蒙版素材', source: 'assets/images/mask.png', startMs: 0, durationMs: 1000 }
  t.after(async () => { await React.act(async () => root.unmount()); for (const [name, descriptor] of previous) { if (descriptor) Object.defineProperty(globalThis, name, descriptor); else Reflect.deleteProperty(globalThis, name) } dom.close() })
  await React.act(async () => root.render(React.createElement(MediaProjectEditor, { sessionId: 'mask', designPath: 'd', node: { id: 'p', type: 'media-project', projectKind: 'video', width: 320, height: 200, durationMs: 1000, tracks: [{ id: 'v', kind: 'video', name: '视频', clips: [clip] }] }, nodes: [], onClose() {}, onConfirm(tracks: MediaProjectTrack[]) { saved = tracks } })))
  const click = async (label: string) => React.act(async () => { const button = host.querySelector<HTMLButtonElement>(`[aria-label="${label}"]`) ?? [...host.querySelectorAll<HTMLButtonElement>('button')].find(item => item.textContent === label)!; button.click() })
  const change = async (label: string, value: string) => React.act(async () => { const input = host.querySelector<HTMLInputElement>(`[aria-label="${label}"]`)!; Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, 'value')!.set!.call(input, value); input.dispatchEvent(new window.Event('input', { bubbles: true })) })
  const paint = async () => React.act(async () => { const list = [...callbacks.values()]; callbacks.clear(); for (const callback of list) callback(1000) })
  await click('选择片段 蒙版素材'); await React.act(async () => host.querySelector<HTMLButtonElement>('#adjust-tab-effects')!.click()); await click('基础蒙版')
  const image = host.querySelector<HTMLImageElement>('.media-project-media-window img')!
  Object.defineProperties(image, { naturalWidth: { value: 160 }, naturalHeight: { value: 100 }, complete: { value: true } })
  await click('添加矩形蒙版'); await change('蒙版1不透明度', '50'); await click('反转蒙版1'); await click('编辑蒙版1形状'); await change('蒙版1点1 X', '0.1')
  await paint(); assert.equal(latest[0].opacity, .5); assert.equal(latest[0].inverted, true); assert.equal(latest[0].points[0].x, .1)
  await click('撤销'); await paint(); assert.equal(latest[0].points[0].x, .25)
  await click('重做'); await click('保存')
  const persisted = (saved[0]!.clips[0] as any).masks[0]
  assert.equal(persisted.points[0].x, .1); assert.equal(persisted.opacity, .5)
  await click('复制蒙版1'); await paint(); assert.equal(latest.length, 2); assert.notEqual(latest[0].id, latest[1].id); assert.notEqual(latest[0].points, latest[1].points)
  await click('撤销'); await paint(); assert.equal(latest.length, 1)
  assert.equal(created, 1); assert.equal(host.querySelector('.media-project-media-window img'), image)
  await click('清空蒙版'); await click('保存'); assert.deepEqual((saved[0]!.clips[0] as any).masks, [])
  assert.equal(host.querySelector('.media-project-media-window img'), image); assert.equal('masks' in clip, false)
})
