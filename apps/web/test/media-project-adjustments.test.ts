/**
 * [INPUT]: 依赖工程属性、绘制函数、桌面词表、隔离 DOM 和显式宿主替身。
 * [OUTPUT]: 验证布局变换、文字外观、字体导入状态和导出绘制。
 * [POS]: 媒体工程属性回归；纯计算用例不读取真实宿主。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
import test, { before } from 'node:test'
import assert from 'node:assert/strict'
import { createRequire } from 'node:module'
import * as React from 'react'
import type { MediaProjectClip, MediaProjectMediaClip, MediaProjectTrack } from '@monkeyai/protocol'
import { createSourceLoader, initTestI18n } from './helpers/load-source.ts'

import { createMarkdownDom } from './helpers/markdown-dom.ts'

before(async () => { await initTestI18n('zh-CN') })
const loader = createSourceLoader({
  '@/services/host': { windowTarget: () => null, host: {} },
  '@hugeicons/react': { HugeiconsIcon: () => null }, '@hugeicons/core-free-icons': {},
  '@/services/acp': { connect: async () => ({ request: async () => ({}) }) },
  './AudioNodeContent': { AudioClipWaveform: () => null },
  './color-grading-renderer': { ColorGradingRenderer: class { render() {} dispose() {} } },
})
const { MediaProjectAdjustPanel, mediaProjectAdjustTabs } = loader.load(loader.source('features/design-canvas/MediaProjectAdjustPanel.tsx')) as any
const { DEFAULT_MEDIA_PROJECT_TRANSFORM, mediaProjectAlignment, mediaProjectTextAppearance, mediaProjectVisualLayout, mediaProjectVisualTransform } = loader.load(loader.source('features/design-canvas/media-project-adjustments.ts')) as any
const { DEFAULT_COLOR_GRADING } = loader.load(loader.source('features/design-canvas/color-grading.ts')) as any
const { mediaProjectEffectGrading, hasMediaProjectEffects } = loader.load(loader.source('features/design-canvas/media-project-effects.ts')) as any
const { drawMediaProjectVisual, drawSubtitle } = loader.load(loader.source('features/design-canvas/media-project-export.ts')) as any
const visual: MediaProjectMediaClip = { id: 'clip', kind: 'video', title: '画面', source: 'assets/videos/a.mp4', startMs: 0, durationMs: 3000 }

test('原版对齐保留 cover 的完整像素，圆角按输出尺寸裁切实际素材', () => {
  const transform = { ...DEFAULT_MEDIA_PROJECT_TRANSFORM, fitMode: 'cover', scaleX: 1.5, rotation: 30, borderRadius: 20 }
  assert.deepEqual(mediaProjectAlignment(transform, { width: 800, height: 400 }, { width: 400, height: 400 }, 'left'), { x: 1.5 })
  assert.deepEqual(mediaProjectAlignment(transform, { width: 800, height: 400 }, { width: 400, height: 400 }, 'right'), { x: -.5 })
  assert.deepEqual(mediaProjectAlignment(transform, { width: 800, height: 400 }, { width: 400, height: 400 }, 'center-y'), { y: .5 })
  const calls: Array<[string, ...unknown[]]> = []
  const ctx = Object.fromEntries(['save', 'restore', 'translate', 'rotate', 'scale', 'beginPath', 'roundRect', 'clip', 'drawImage'].map(name => [name, (...values: unknown[]) => calls.push([name, ...values])]))
  drawMediaProjectVisual(ctx, 'source', 800, 400, 800, 800, transform, 2)
  assert.deepEqual(calls.find(call => call[0] === 'roundRect'), ['roundRect', -800, -400, 1600, 800, 40])
  assert.ok(calls.findIndex(call => call[0] === 'clip') < calls.findIndex(call => call[0] === 'drawImage'))
})

test('文字预览与绘制包含斜体、描边、阴影和下划线，不钳制画外位置', () => {
  const style = { fontFamily: 'Arial', fontSize: 48, fontWeight: 700, color: '#ffffff', textAlign: 'center', lineHeight: 1.2, letterSpacing: 0, fontStyle: 'italic', textDecoration: 'underline', strokeWidth: 4, strokeColor: '#ff0000', shadowColor: '#00000080', shadowOffsetX: 10, shadowOffsetY: -4, shadowBlur: 6, backgroundColor: '#00336680', x: 1.5, y: -.5, scaleX: 1.25, scaleY: .5 }
  const appearance = mediaProjectTextAppearance(style, 2)
  assert.equal(appearance.fontStyle, 'italic')
  assert.equal(appearance.WebkitTextStrokeWidth, 8)
  assert.equal(appearance.textShadow, '20px -8px 12px #00000080')
  assert.equal(appearance.transform, 'scale(1.25, 0.5)')
  const calls: Array<[string, ...unknown[]]> = []
  const ctx: any = { getTransform: () => ({ a: 0, b: 2, c: -2, d: 0 }), measureText: (text: string) => ({ width: text.length * 24, actualBoundingBoxDescent: ctx.textBaseline === 'alphabetic' ? 5 : 20 }) }
  for (const name of ['save', 'restore', 'translate', 'rotate', 'scale', 'fillRect', 'strokeText', 'fillText']) ctx[name] = (...values: unknown[]) => calls.push([name, ...values])
  drawSubtitle(ctx, '测试', style, 640, 360)
  assert.equal(ctx.font, 'italic 700 48px Arial')
  assert.deepEqual(calls.find(call => call[0] === 'translate'), ['translate', 960, -180])
  assert.deepEqual(calls.find(call => call[0] === 'scale'), ['scale', 1.25, .5])
  assert.equal(ctx.shadowOffsetX, 8)
  assert.equal(ctx.shadowOffsetY, 20)
  assert.equal(ctx.shadowBlur, 12)
  assert.ok(calls.findIndex(call => call[0] === 'strokeText') < calls.findIndex(call => call[0] === 'fillText'))
  assert.deepEqual(calls.filter(call => call[0] === 'fillRect').at(-1), ['fillRect', -24, 19.8, 48, 2.4000000000000004])
})

test('基础文字控件实际更新预览，撤销重做及保存保留样式', async t => {
  const dom = createMarkdownDom()
  const locale = await initTestI18n('zh-CN', 'ar', 'fr-FR')
  const { createRoot } = createRequire(import.meta.url)('react-dom/client')
  const host = document.createElement('div')
  document.body.append(host)
  const root = createRoot(host)
  t.after(async () => { await React.act(async () => root.unmount()); dom.close() })
  const { MediaProjectEditor } = loader.load(loader.source('features/design-canvas/MediaProjectTools.tsx')) as any
  const clip = { id: 'text', kind: 'text', text: '基础文字', startMs: 0, durationMs: 3000, style: { fontFamily: 'Arial', fontSize: 48, fontWeight: 400, color: '#ffffff', textAlign: 'center', lineHeight: 1.2, letterSpacing: 0, x: .2, y: .8 } }
  let saved: MediaProjectTrack[] = []
  await React.act(async () => root.render(React.createElement(MediaProjectEditor, { sessionId: 's', designPath: 'd', node: { id: 'p', type: 'media-project', projectKind: 'video', width: 640, height: 360, tracks: [{ id: 't', kind: 'text', name: '文字', clips: [clip] }] }, nodes: [], onClose() {}, onConfirm(value: MediaProjectTrack[]) { saved = value } })))
  const click = async (label: string) => { await React.act(async () => { const button = host.querySelector<HTMLButtonElement>(`[aria-label="${label}"]`) ?? [...host.querySelectorAll<HTMLButtonElement>('button')].find(item => item.textContent === label)!; button.click() }) }
  const change = async (label: string, value: string) => { await React.act(async () => { const input = host.querySelector<HTMLInputElement>(`[aria-label="${label}"]`)!; Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, 'value')!.set!.call(input, value); input.dispatchEvent(new window.Event('input', { bubbles: true })) }) }
  await click('选择片段 基础文字')
  await click('样式')
  assert.equal(host.querySelector<HTMLInputElement>('[aria-label="字号数值"]')!.min, '8')
  assert.equal(host.querySelector<HTMLInputElement>('[aria-label="行高数值"]')!.max, '3')
  assert.equal(host.querySelector<HTMLInputElement>('[aria-label="字间距数值"]')!.min, '-10')
  await click('粗体'); await click('斜体'); await click('下划线')
  await change('描边宽度数值', '4'); await change('阴影 X 偏移数值', '10'); await change('阴影模糊数值', '8')
  const overlay = () => host.querySelector<HTMLElement>('.media-project-player-subtitle')!
  assert.equal(overlay().style.fontStyle, 'italic')
  assert.equal(overlay().style.fontWeight, '700')
  assert.equal(overlay().style.textDecoration, 'underline')
  assert.match(overlay().style.textShadow, /10px 0px 8px/)
  await click('撤销')
  assert.match(overlay().style.textShadow, /10px 0px 0px/)
  await click('重做')
  await click('水平居中')
  assert.equal(overlay().style.left, '50%')
  assert.equal(overlay().style.top, '80%', '单轴居中保留另一轴')
  await click('保存')
  const style = (saved[0]!.clips[0] as any).style
  assert.deepEqual([style.fontWeight, style.fontStyle, style.textDecoration, style.strokeWidth, style.shadowOffsetX, style.shadowBlur, style.x, style.y], [700, 'italic', 'underline', 4, 10, 8, .5, .8])
  assert.equal(clip.style.fontWeight, 400, '不改写传入的工程')
  const fontFile = host.querySelector<HTMLInputElement>('input[aria-label="自定义字体文件"]')!
  const upload = async (name: string) => {
    Object.defineProperty(fontFile, 'files', { configurable: true, value: [new File(['font fixture'], name)] })
    await React.act(async () => { fontFile.dispatchEvent(new window.Event('change', { bubbles: true })) })
  }
  const fontAlert = () => host.querySelector('.media-project-adjust-panel [role="alert"]')?.textContent
  await upload('notes.txt')
  assert.match(fontAlert()!, /TTF、OTF、WOFF/)
  await React.act(async () => { await locale.changeLanguage('ar') })
  assert.match(fontAlert()!, /اختر ملف خط/)
  assert.equal(host.querySelector<HTMLTextAreaElement>('.media-project-adjust-text-preview')?.value, clip.text)
  // 模拟能解码字体但没有 IndexedDB 的宿主，保留真实的导入、选择与工程保存路径。
  const priorFace = Object.getOwnPropertyDescriptor(globalThis, 'FontFace')
  Object.defineProperty(globalThis, 'FontFace', { configurable: true, value: class { async load() { return this } } })
  t.after(() => { if (priorFace) Object.defineProperty(globalThis, 'FontFace', priorFace); else Reflect.deleteProperty(globalThis, 'FontFace') })
  Object.defineProperty(document, 'fonts', { value: { add() {}, async load() {} } })
  await upload('خط العرض.woff2')
  assert.match(fontAlert()!, /تعذّر حفظه/)
  await React.act(async () => { await locale.changeLanguage('fr-FR') })
  assert.match(fontAlert()!, /n’a pas pu être enregistrée/)
  assert.equal(host.querySelector('[aria-label="Police"]')?.textContent?.trim(), 'خط العرض')
  await React.act(async () => { await locale.changeLanguage('zh-CN') })
  await click('保存')
  assert.equal((saved[0]!.clips[0] as any).style.fontFamily, 'خط العرض')
  assert.equal((saved[0]!.clips[0] as any).text, clip.text)
})

test('adjust tabs only expose properties supported by the selected clip type', () => {
  assert.deepEqual(mediaProjectAdjustTabs(visual), ['transform', 'color', 'effects', 'audio', 'speed'])
  assert.deepEqual(mediaProjectAdjustTabs({ ...visual, kind: 'image' }), ['transform', 'color', 'effects', 'speed'])
  assert.deepEqual(mediaProjectAdjustTabs({ ...visual, kind: 'audio' }), ['audio'])
  assert.deepEqual(mediaProjectAdjustTabs({ kind: 'text' }), ['transform', 'style'])
  assert.deepEqual(mediaProjectAdjustTabs({ kind: 'text' }, { kind: 'subtitle' }), ['style'])
})

test('signed color adjustments compose with effects and independently activate GPU rendering', () => {
  const grading = { ...DEFAULT_COLOR_GRADING, brightness: -60, saturation: -100, temperature: -40 }
  const result = mediaProjectEffectGrading([{ kind: 'brightness', intensity: .2 }], grading)
  assert.equal(result.grading.brightness, -40)
  assert.equal(result.grading.saturation, -100)
  assert.equal(result.grading.temperature, -40)
  assert.equal(hasMediaProjectEffects([], grading), true)
  assert.equal(hasMediaProjectEffects([], DEFAULT_COLOR_GRADING), false)
  assert.equal(mediaProjectEffectGrading([{ kind: 'brightness', intensity: 1 }], { ...DEFAULT_COLOR_GRADING, brightness: 100 }).grading.brightness, 100)
})

test('visual layout matches contain, cover and stretch with separate clip transforms', () => {
  const contain = mediaProjectVisualLayout(800, 400, 400, 400)
  assert.deepEqual([contain.width, contain.height, contain.sourceWidth, contain.sourceHeight], [400, 200, 800, 400])
  const cover = mediaProjectVisualLayout(800, 400, 400, 400, { ...DEFAULT_MEDIA_PROJECT_TRANSFORM, fitMode: 'cover' })
  assert.deepEqual([cover.width, cover.height, cover.sourceX, cover.sourceY, cover.sourceWidth, cover.sourceHeight], [800, 400, 0, 0, 800, 400])
  const stretch = mediaProjectVisualLayout(800, 400, 400, 400, { ...DEFAULT_MEDIA_PROJECT_TRANSFORM, fitMode: 'stretch' })
  assert.deepEqual([stretch.width, stretch.height, stretch.sourceWidth, stretch.sourceHeight], [400, 400, 800, 400])
  assert.equal(mediaProjectVisualTransform({ ...DEFAULT_MEDIA_PROJECT_TRANSFORM, x: .75, y: .25, scaleX: 2, scaleY: .5, rotation: 30 }), 'translate(25%, -25%) rotate(30deg) scale(2, 0.5)')
  const calls: Array<[string, ...unknown[]]> = []
  const ctx = Object.fromEntries(['save', 'restore', 'translate', 'rotate', 'scale', 'drawImage'].map(name => [name, (...values: unknown[]) => calls.push([name, ...values])]))
  drawMediaProjectVisual(ctx, 'source', 800, 400, 400, 400, { ...DEFAULT_MEDIA_PROJECT_TRANSFORM, x: .75, y: .25, rotation: 90, scaleX: 2, fitMode: 'cover' })
  assert.deepEqual(calls, [['save'], ['translate', 300, 100], ['rotate', Math.PI / 2], ['scale', 2, 1], ['drawImage', 'source', 0, 0, 800, 400, -400, -200, 800, 400], ['restore']])
})

test('type-specific controls update clip drafts, reset grading and disable locked track edits', async t => {
  const locale = await initTestI18n('zh-CN', 'ar', 'fr-FR')
  const dom = createMarkdownDom()
  const { createRoot } = createRequire(import.meta.url)('react-dom/client')
  const host = document.createElement('div')
  document.body.append(host)
  const root = createRoot(host)
  let clip: MediaProjectClip = visual
  let locked = false
  const render = async () => { await React.act(async () => root.render(React.createElement(MediaProjectAdjustPanel, { key: clip.kind, clip, track: { kind: clip.kind === 'audio' ? 'audio' : 'video', locked }, projectSize: { width: 640, height: 360 }, sourceSize: { width: 800, height: 400 }, onChange(update: (value: MediaProjectClip) => MediaProjectClip) { clip = update(clip) } }))) }
  t.after(async () => { await React.act(async () => root.unmount()); dom.close() })
  const tab = async (label: string) => { await React.act(async () => [...host.querySelectorAll<HTMLButtonElement>('[role="tab"]')].find(button => button.textContent === label)!.click()) }
  const change = async (label: string, value: string) => {
    const input = host.querySelector<HTMLInputElement>(`[aria-label="${label}"]`)!
    await React.act(async () => { Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, 'value')!.set!.call(input, value); input.dispatchEvent(new window.Event('input', { bubbles: true })) })
    await render()
  }
  await render()
  await change('X 位置数值', '160')
  assert.equal((clip as MediaProjectMediaClip).transform?.x, .75, '像素偏移按实际工程尺寸换算，不写坏旧比例坐标')
  await change('X 缩放', '150')
  assert.equal((clip as MediaProjectMediaClip).transform?.scaleX, 1.5)
  const before = structuredClone(clip)
  await React.act(async () => { await locale.changeLanguage('ar') })
  assert.deepEqual(clip, before)
  assert.equal(host.querySelector('[role="tab"][aria-selected="true"]')?.textContent, 'التحويل')
  await React.act(async () => [...host.querySelectorAll<HTMLButtonElement>('button')].find(button => button.textContent === 'محاذاة إلى اليمين')!.click())
  await render()
  assert.equal((clip as MediaProjectMediaClip).transform?.x, .25, '对齐使用素材适配后尺寸和缩放')
  await React.act(async () => { await locale.changeLanguage('fr-FR') })
  assert.equal(host.querySelector('button[aria-label="Mode de fusion"]')?.textContent?.trim(), 'Normal')
  await React.act(async () => { await locale.changeLanguage('zh-CN') })
  await change('圆角', '80')
  assert.equal((clip as MediaProjectMediaClip).transform?.borderRadius, 80)
  await change('不透明度', '40')
  assert.equal((clip as MediaProjectMediaClip).transform?.opacity, .4)
  await tab('颜色')
  await change('亮度', '-70')
  assert.equal((clip as MediaProjectMediaClip).colorGrading?.brightness, -70)
  await React.act(async () => host.querySelector<HTMLButtonElement>('[aria-label="重置调色"]')!.click())
  assert.deepEqual((clip as MediaProjectMediaClip).colorGrading, DEFAULT_COLOR_GRADING)
  locked = true
  await render()
  assert.ok([...host.querySelectorAll<HTMLInputElement>('input')].every(input => input.disabled))
  locked = false
  clip = { ...visual, kind: 'audio' }
  await render()
  assert.deepEqual([...host.querySelectorAll('[role="tab"]')].map(button => button.textContent), ['音频'])
  assert.equal(host.querySelector('[aria-label="亮度"]'), null)
  assert.equal(host.querySelector('.media-project-adjust-effects'), null)
})

test('adjustment gestures update the paused stage immediately and commit one undo step', async t => {
  const dom = createMarkdownDom()
  const { createRoot } = createRequire(import.meta.url)('react-dom/client')
  window.HTMLMediaElement.prototype.pause = () => {}
  const host = document.createElement('div')
  document.body.append(host)
  const root = createRoot(host)
  t.after(async () => { await React.act(async () => root.unmount()); dom.close() })
  const { MediaProjectEditor } = loader.load(loader.source('features/design-canvas/MediaProjectTools.tsx')) as any
  let saved: MediaProjectTrack[] = []
  await React.act(async () => root.render(React.createElement(MediaProjectEditor, { sessionId: 's', designPath: 'd', node: { id: 'p', type: 'media-project', projectKind: 'video', width: 640, height: 360, tracks: [{ id: 'v', kind: 'video', name: '视频', clips: [visual] }] }, nodes: [], onClose() {}, onConfirm(value: MediaProjectTrack[]) { saved = value } })))
  const button = (label: string) => host.querySelector<HTMLButtonElement>(`[aria-label="${label}"]`)!
  await React.act(async () => { button('选择片段 画面').click(); button('调整').click() })
  const range = host.querySelector<HTMLInputElement>('[aria-label="旋转"]')!
  await React.act(async () => range.dispatchEvent(new window.Event('pointerdown', { bubbles: true })))
  for (const value of ['20', '40', '60']) {
    await React.act(async () => { Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, 'value')!.set!.call(range, value); range.dispatchEvent(new window.Event('input', { bubbles: true })) })
    assert.match(host.querySelector<HTMLElement>('.media-project-visual-transform')!.style.transform, new RegExp(`rotate\\(${value}deg\\)`), '不用播放或保存即可更新画面变换')
  }
  await React.act(async () => document.dispatchEvent(new window.Event('pointerup', { bubbles: true })))
  await React.act(async () => button('撤销').click())
  assert.match(host.querySelector<HTMLElement>('.media-project-visual-transform')!.style.transform, /rotate\(0deg\)/)
  assert.equal(button('撤销').disabled, true, '拖动多个数值只留一条撤销记录')
  await React.act(async () => button('重做').click())
  await React.act(async () => [...host.querySelectorAll<HTMLButtonElement>('button')].find(item => item.textContent === '保存')!.click())
  assert.equal((saved[0]!.clips[0] as MediaProjectMediaClip).transform?.rotation, 60)
  assert.equal(visual.transform, undefined, '不修改原工程素材')
})
