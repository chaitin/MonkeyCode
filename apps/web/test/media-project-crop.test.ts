/**
 * [INPUT]: 依赖媒体工程、真实语言资源、源码加载器与宿主替身。
 * [OUTPUT]: 验证裁剪比例、边界、手势中切换语言和局部草稿提交。
 * [POS]: 媒体功能回归；纯计算用例不读取真实宿主。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
import assert from 'node:assert/strict'
import { createRequire } from 'node:module'
import { readFileSync } from 'node:fs'
import { designMediaCsp } from '@monkeyai/host-bridge'
import test from 'node:test'
import type { CanvasCrop, MediaProjectTrack } from '@monkeyai/protocol'
import { createSourceLoader, initTestI18n } from './helpers/load-source.ts'
import * as React from 'react'
import { createMarkdownDom } from './helpers/markdown-dom.ts'

const loader = createSourceLoader({ '@/services/host': { windowTarget: () => null, host: {} },
  '@hugeicons/react': { HugeiconsIcon: () => null }, '@hugeicons/core-free-icons': {},
  '@/services/acp': { connect: async () => ({ request: async () => ({ url: 'https://media.local/crop.png' }) }) },
  './AudioClipWaveform': { AudioClipWaveform: () => null },
  './color-grading-renderer': { ColorGradingRenderer: class {} },
})
const { FULL_MEDIA_PROJECT_CROP, MEDIA_PROJECT_CROP_RATIOS, mediaProjectCropRatio, moveMediaProjectCrop } = loader.load(loader.source('features/design-canvas/media-project-crop.ts')) as any
const { mediaProjectVisualLayout, DEFAULT_MEDIA_PROJECT_TRANSFORM, mediaProjectAlignment } = loader.load(loader.source('features/design-canvas/media-project-adjustments.ts')) as any

const valid = (crop: CanvasCrop) => { assert.ok(crop.x >= 0 && crop.y >= 0); assert.ok(crop.width >= .05 - 1e-9 && crop.height >= .05 - 1e-9); assert.ok(crop.x + crop.width <= 1 + 1e-9 && crop.y + crop.height <= 1 + 1e-9) }

test('真实 CSP 允许导出读取本机预处理 Blob，但不开放额外脚本来源', () => {
  const policy = designMediaCsp([]).split(';').map(value => value.trim())
  assert.ok(policy.find(value => value.startsWith('connect-src '))!.split(/\s+/).includes('blob:'))
  assert.equal(policy.find(value => value.startsWith('script-src ')), "script-src 'self'")
})

test('原版裁剪比例目录按实际像素宽高计算，不把归一化正方形当作像素正方形', () => {
  assert.deepEqual(MEDIA_PROJECT_CROP_RATIOS.map((item: any) => item.id), ['free', '9:16', '16:9', '1:1', '4:3', '3:4'])
  for (const ratio of [9 / 16, 16 / 9, 1, 4 / 3, 3 / 4]) {
    const crop = mediaProjectCropRatio(FULL_MEDIA_PROJECT_CROP, ratio, { width: 1920, height: 1080 })
    valid(crop)
    assert.ok(Math.abs(crop.width * 1920 / (crop.height * 1080) - ratio) < 1e-9)
  }
  assert.deepEqual(mediaProjectCropRatio(FULL_MEDIA_PROJECT_CROP, 1, { width: 800, height: 400 }), { x: .25, y: 0, width: .5, height: 1 })
})

test('移动与八手柄始终约束在素材内，比例锁定时边角均保持比例', () => {
  const start = { x: .25, y: .25, width: .5, height: .5 }
  for (const handle of ['center', 'nw', 'ne', 'sw', 'se', 'n', 's', 'w', 'e']) for (const dx of [-2, -.13, 0, .13, 2]) for (const dy of [-2, -.09, 0, .09, 2]) {
    valid(moveMediaProjectCrop(start, handle, dx, dy))
    for (const ratio of [.5, 1, 2]) {
      const initial = mediaProjectCropRatio(FULL_MEDIA_PROJECT_CROP, ratio, { width: 1, height: 1 })
      const crop = moveMediaProjectCrop(initial, handle, dx, dy, ratio)
      valid(crop)
      assert.ok(Math.abs(crop.width / crop.height - ratio) < 1e-9)
    }
  }
  assert.deepEqual(moveMediaProjectCrop(start, 'center', 2, -2), { x: .5, y: 0, width: .5, height: .5 })
  assert.deepEqual(start, { x: .25, y: .25, width: .5, height: .5 })
})

test('裁剪后的适配、对齐和导出使用同一源区域，cover 不额外丢掉可移动像素', () => {
  const transform = { ...DEFAULT_MEDIA_PROJECT_TRANSFORM, crop: { x: .25, y: 0, width: .5, height: 1 } }
  const contain = mediaProjectVisualLayout(800, 400, 640, 360, transform)
  assert.deepEqual([contain.sourceX, contain.sourceY, contain.sourceWidth, contain.sourceHeight, contain.width, contain.height], [200, 0, 400, 400, 360, 360])
  const cover = mediaProjectVisualLayout(800, 400, 640, 360, { ...transform, fitMode: 'cover' })
  assert.deepEqual([cover.sourceX, cover.sourceWidth, cover.width, cover.height], [200, 400, 640, 640])
  assert.deepEqual(mediaProjectAlignment(transform, { width: 800, height: 400 }, { width: 640, height: 360 }, 'left'), { x: 180 / 640 })
  const { drawMediaProjectVisual } = loader.load(loader.source('features/design-canvas/media-project-export.ts')) as any
  const calls: unknown[][] = []
  const ctx = Object.fromEntries(['save', 'restore', 'translate', 'rotate', 'scale', 'drawImage'].map(name => [name, (...args: unknown[]) => calls.push([name, ...args])]))
  drawMediaProjectVisual(ctx, 'source', 800, 400, 640, 360, transform)
  assert.deepEqual(calls.find(call => call[0] === 'drawImage'), ['drawImage', 'source', 200, 0, 400, 400, -180, -180, 360, 360])
})

test('裁剪拖动与比例切换只改局部草稿；应用、尺寸、撤销和保存为同一操作', async t => {
  const dom = createMarkdownDom()
  const locale = await initTestI18n('zh-CN', 'ar', 'ja-JP')
  const { createRoot } = createRequire(import.meta.url)('react-dom/client')
  const { MediaProjectEditor } = loader.load(loader.source('features/design-canvas/MediaProjectTools.tsx')) as any
  const host = document.createElement('div'); document.body.append(host)
  const root = createRoot(host)
  window.HTMLMediaElement.prototype.pause = () => {}
  let saved: MediaProjectTrack[] = [], savedSize = { width: 0, height: 0 }
  const clip = { id: 'image', kind: 'image', title: '裁剪图片', source: 'assets/images/crop.png', startMs: 0, durationMs: 3000 }
  t.after(async () => { await React.act(async () => root.unmount()); dom.close() })
  await React.act(async () => root.render(React.createElement(MediaProjectEditor, { sessionId: 'crop', designPath: 'd', node: { id: 'project', type: 'media-project', projectKind: 'video', width: 800, height: 400, tracks: [{ id: 'v', kind: 'video', name: '视频', clips: [clip] }] }, nodes: [], onClose() {}, onConfirm(tracks: MediaProjectTrack[], _duration: number, size: typeof savedSize) { saved = tracks; savedSize = size } })))
  const click = async (label: string) => { await React.act(async () => { const button = host.querySelector<HTMLButtonElement>(`[aria-label="${label}"]`) ?? [...host.querySelectorAll<HTMLButtonElement>('button')].find(item => item.textContent === label)!; button.click() }) }
  const load = async () => React.act(async () => {
    for (const image of host.querySelectorAll<HTMLImageElement>('.media-project-media-window img,.media-project-crop-area img')) {
      Object.defineProperties(image, { naturalWidth: { configurable: true, value: 800 }, naturalHeight: { configurable: true, value: 400 } })
      image.dispatchEvent(new window.Event('load'))
    }
  })
  const pointer = (type: string, x: number) => { const event = new window.MouseEvent(type, { bubbles: true, clientX: x, clientY: 400, button: 0 }); Object.defineProperty(event, 'pointerId', { value: 1 }); return event }
  await click('选择片段 裁剪图片'); await click('裁剪画面'); await load()
  assert.equal(host.querySelectorAll('.media-project-crop-handle').length, 8)
  assert.equal([...host.querySelectorAll<HTMLButtonElement>('button')].find(item => item.textContent === '应用裁剪')!.disabled, false)
  host.querySelector<HTMLElement>('.media-project-crop-area')!.getBoundingClientRect = () => ({ width: 800, height: 400 }) as DOMRect
  const handle = host.querySelector<HTMLElement>('[aria-label="裁剪右下角"]')!
  await React.act(async () => { handle.dispatchEvent(pointer('pointerdown', 800)) })
  await React.act(async () => { await locale.changeLanguage('ar') })
  assert.equal(host.querySelector('[aria-label="مقبض الاقتصاص السفلي الأيمن"]'), handle)
  assert.equal(host.querySelector('.media-project-crop-area')?.getAttribute('dir'), 'ltr')
  await React.act(async () => { handle.dispatchEvent(pointer('pointermove', 400)); handle.dispatchEvent(pointer('pointerup', 400)) })
  assert.equal(host.querySelector<HTMLElement>('.media-project-crop-selection')!.style.width, '50%')
  assert.ok(host.querySelector('.media-project-crop-info')?.textContent?.includes(new Intl.NumberFormat('ar', { style: 'percent' }).format(.5)))
  await click('إلغاء الاقتصاص')
  await React.act(async () => { await locale.changeLanguage('zh-CN') })
  assert.equal(host.querySelector('[aria-label="画面裁剪"]'), null)
  assert.equal(host.querySelector<HTMLButtonElement>('[aria-label="撤销"]')!.disabled, true)
  await click('裁剪画面'); await load(); await click('裁剪比例 1:1'); await click('应用裁剪')
  assert.equal(host.querySelector<HTMLElement>('.media-project-player-stage')!.dataset.projectWidth, '400')
  assert.equal(host.querySelector<HTMLElement>('.media-project-media-window img')!.style.width, '200%')
  assert.equal(host.querySelector<HTMLElement>('.media-project-media-window img')!.style.maxWidth, 'none')
  await click('调整裁剪'); await load()
  const saveDuringCrop = new window.KeyboardEvent('keydown', { key: 's', metaKey: true, bubbles: true, cancelable: true })
  await React.act(async () => { document.dispatchEvent(saveDuringCrop); document.dispatchEvent(new window.KeyboardEvent('keydown', { key: ' ', bubbles: true, cancelable: true })) })
  assert.equal(saveDuringCrop.defaultPrevented, true, '裁剪期间仍拦截工程保存快捷键')
  assert.equal(saved.length, 0, '未应用裁剪时不提交工程草稿')
  assert.equal(host.querySelector('[aria-label="暂停媒体工程"]'), null, '裁剪期间空格不启动工程播放')
  await React.act(async () => { document.dispatchEvent(new window.KeyboardEvent('keydown', { key: 'Escape', bubbles: true })) })
  assert.equal(host.querySelector('[aria-label="画面裁剪"]'), null, '全局 Escape 仍可退出裁剪模式')
  await click('撤销')
  assert.equal(host.querySelector<HTMLElement>('.media-project-player-stage')!.dataset.projectWidth, '800')
  assert.equal(host.querySelector<HTMLButtonElement>('[aria-label="撤销"]')!.disabled, true)
  await click('重做'); await click('保存')
  assert.deepEqual((saved[0]!.clips[0] as any).transform.crop, { x: .25, y: 0, width: .5, height: 1 })
  assert.deepEqual(savedSize, { width: 400, height: 400 })
  assert.equal('transform' in clip, false)
  await click('重置裁剪')
  assert.equal(host.querySelector<HTMLElement>('.media-project-media-window img')!.style.width, '100%')
  assert.equal(host.querySelector<HTMLElement>('.media-project-player-stage')!.dataset.projectWidth, '400', '重置裁剪不擅自更改已经调整的工程画幅')
  await click('裁剪画面')
  await React.act(async () => { host.querySelector('.media-project-crop-area img')!.dispatchEvent(new window.Event('error')) })
  assert.equal(host.querySelector('.media-project-crop-viewport [role="alert"]')?.textContent, '图片读取失败，无法裁剪')
  await React.act(async () => { await locale.changeLanguage('ja-JP') })
  assert.equal(host.querySelector('.media-project-crop-viewport [role="alert"]')?.textContent, '画像を読み込めないため、クロップできません。')
  assert.ok([...host.querySelectorAll('button')].find(button => button.textContent === 'クロップを適用')?.disabled)
})
