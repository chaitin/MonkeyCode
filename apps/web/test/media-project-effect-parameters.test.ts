/**
 * [INPUT]: 读取媒体工程编辑器、真实桌面词表与可控的媒体数据。
 * [OUTPUT]: 核对属性编辑、跨语言切换、保存重开、预览及导出坐标。
 * [POS]: 媒体工程的交互与数据契约回归。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
import test, { before } from 'node:test'
import assert from 'node:assert/strict'
import { createRequire } from 'node:module'
import * as React from 'react'
import { MEDIA_PROJECT_EFFECT_PARAMETERS, type MediaProjectEffect, type MediaProjectMediaClip, type MediaProjectTrack } from '@monkeyai/protocol'
import { createSourceLoader, initTestI18n } from './helpers/load-source.ts'

before(async () => { await initTestI18n('zh-CN') })
import { createMarkdownDom } from './helpers/markdown-dom.ts'

const loader = createSourceLoader({ '@hugeicons/react': { HugeiconsIcon: () => null }, '@hugeicons/core-free-icons': {}, '@/services/acp': { connect: async () => ({ request: async () => ({}) }) }, './AudioNodeContent': { AudioClipWaveform: () => null } })
const { setMediaProjectEffectParameter, mediaProjectEffectGrading, hasMediaProjectEffects } = loader.load(loader.source('features/design-canvas/media-project-effects.ts')) as any
const { DEFAULT_COLOR_GRADING } = loader.load(loader.source('features/design-canvas/color-grading.ts')) as any

test('画中画使用原版11个预设和高亮容差，保留无关变换', () => {
  const { MEDIA_PROJECT_PIP_PRESETS, mediaProjectPipPreset, mediaProjectActivePipPreset } = loader.load(loader.source('features/design-canvas/media-project-adjustments.ts')) as any
  const original = { x: .5, y: .5, scaleX: 1, scaleY: 1, rotation: 35, opacity: .4, borderRadius: 20, fitMode: 'cover' }
  assert.equal(MEDIA_PROJECT_PIP_PRESETS.length, 11)
  for (const preset of MEDIA_PROJECT_PIP_PRESETS) {
    const next = mediaProjectPipPreset(original, preset.id)
    assert.deepEqual(next, { ...original, x: .5 + preset.x, y: .5 + preset.y, scaleX: preset.scaleX, scaleY: preset.scaleY })
    assert.equal(mediaProjectActivePipPreset(next), preset.id)
  }
  assert.equal(mediaProjectActivePipPreset({ ...original, scaleX: .96 }), 'fullscreen')
  assert.equal(mediaProjectActivePipPreset({ ...original, scaleX: .94 }), undefined)
  assert.equal(mediaProjectPipPreset(original, 'unknown'), original)
  assert.equal(original.scaleX, 1)
})

test('调整效果只展示有实际逻辑的分区，未迁移能力没有入口', async t => {
  const dom = createMarkdownDom()
  const { createRoot } = createRequire(import.meta.url)('react-dom/client')
  const { MediaProjectAdjustPanel } = loader.load(loader.source('features/design-canvas/MediaProjectAdjustPanel.tsx')) as any
  const host = document.createElement('div'); document.body.append(host)
  const root = createRoot(host)
  let clip: MediaProjectMediaClip = { id: 'clip', kind: 'video', source: 'assets/videos/a.mp4', startMs: 0, durationMs: 3000, transform: { x: .5, y: .5, scaleX: 1, scaleY: 1, rotation: 35, opacity: .4, borderRadius: 20, fitMode: 'cover' } }
  let locked = false
  const render = async () => { await React.act(async () => root.render(React.createElement(MediaProjectAdjustPanel, { clip, disabled: locked, onChange(update: (clip: MediaProjectMediaClip) => MediaProjectMediaClip) { clip = update(clip) } }))) }
  t.after(async () => { await React.act(async () => root.unmount()); dom.close() })
  const click = async (selector: string) => { await React.act(async () => host.querySelector<HTMLButtonElement>(selector)!.click()); await render() }
  await render()
  await click('#adjust-tab-effects')
  assert.deepEqual([...host.querySelectorAll('.media-project-effects-disclosure')].map(item => item.textContent), ['视频效果', '色键 / 绿幕', '画中画', '基础蒙版'])
  assert.ok([...host.querySelectorAll('.media-project-effects-disclosure')].every(item => item.getAttribute('aria-expanded') === 'false'), '原版 Ot 默认收起')
  assert.equal(host.querySelector('.media-project-adjust-heading'), null)
  for (const section of [...host.querySelectorAll<HTMLButtonElement>('.media-project-effects-disclosure')]) await React.act(async () => section.click())
  for (const id of ['background-removal', 'particle-effects', 'chroma-key', 'motion-tracking', 'nested', 'adjustment']) assert.equal(host.querySelector(`[data-section-id="${id}"]`), null)
  assert.ok(host.querySelector('[aria-label="启用色键"]'))
  assert.equal(host.querySelector('[aria-label="追踪区域宽度"]'), null)
  assert.doesNotMatch(host.textContent!, /暂未支持|Enable Green Screen|创建复合素材|添加调整图层/)
  assert.ok(host.textContent!.includes('尚未应用效果'))
  assert.equal(host.querySelectorAll('.media-project-pip-presets button').length, 11)
  await click('[aria-label="画中画左上"]')
  assert.ok(Math.abs(clip.transform!.x - .15) < 1e-12)
  assert.equal(clip.transform!.scaleX, .3)
  assert.equal(clip.transform!.rotation, 35)
  const advanced = [...host.querySelectorAll<HTMLButtonElement>('button')].find(item => item.textContent === '显示高级控制')!
  await React.act(async () => advanced.click())
  const input = host.querySelector<HTMLInputElement>('[aria-label="画中画统一缩放"]')!
  assert.deepEqual([input.min, input.max, input.step], ['0.1', '2', '0.01'])
  await React.act(async () => { Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, 'value')!.set!.call(input, '1.25'); input.dispatchEvent(new window.Event('input', { bubbles: true })) })
  await render()
  assert.deepEqual([clip.transform!.scaleX, clip.transform!.scaleY], [1.25, 1.25])
  const reset = [...host.querySelectorAll<HTMLButtonElement>('button')].find(item => item.textContent === '恢复默认')!
  await React.act(async () => reset.click()); await render()
  assert.deepEqual(clip.transform, { x: .5, y: .5, scaleX: 1, scaleY: 1, rotation: 0, opacity: 1, borderRadius: 0, fitMode: 'cover' })
  locked = true; await render()
  assert.ok([...host.querySelectorAll<HTMLButtonElement>('.media-project-pip-presets button')].every(item => item.disabled))
})

test('画中画预设即时更新预览，支持单步撤销重做、保存和导出坐标', async t => {
  const dom = createMarkdownDom()
  const { createRoot } = createRequire(import.meta.url)('react-dom/client')
  const { MediaProjectEditor } = loader.load(loader.source('features/design-canvas/MediaProjectTools.tsx')) as any
  const { drawMediaProjectVisual } = loader.load(loader.source('features/design-canvas/media-project-export.ts')) as any
  window.HTMLMediaElement.prototype.pause = () => {}
  const host = document.createElement('div'); document.body.append(host)
  const root = createRoot(host)
  let saved: any[] = []
  t.after(async () => { await React.act(async () => root.unmount()); dom.close() })
  const clip = { id: 'clip', kind: 'video', title: '画中画测试', source: 'assets/videos/a.mp4', startMs: 0, durationMs: 3000 }
  await React.act(async () => root.render(React.createElement(MediaProjectEditor, { sessionId: 's', designPath: 'd', node: { id: 'p', type: 'media-project', projectKind: 'video', width: 640, height: 360, tracks: [{ id: 'v', kind: 'video', name: '视频', clips: [clip] }] }, nodes: [], onClose() {}, onConfirm(value: any[]) { saved = value } })))
  const click = async (selector: string) => { await React.act(async () => host.querySelector<HTMLButtonElement>(selector)!.click()) }
  await click('[aria-label="选择片段 画中画测试"]'); await click('#adjust-tab-effects'); await click('[data-section-id="pip"] > button'); await click('[aria-label="画中画左上"]')
  const visual = () => host.querySelector<HTMLElement>('.media-project-visual-transform')!.style.transform
  assert.match(visual(), /translate\(-35%, -35%\).*scale\(0.3, 0.3\)/)
  await click('[aria-label="撤销"]')
  assert.match(visual(), /translate\(0%, 0%\).*scale\(1, 1\)/)
  await click('[aria-label="重做"]')
  assert.match(visual(), /scale\(0.3, 0.3\)/)
  await React.act(async () => [...host.querySelectorAll<HTMLButtonElement>('button')].find(item => item.textContent === '保存')!.click())
  const transform = saved[0].clips[0].transform
  const calls: Array<[string, ...unknown[]]> = []
  const ctx = Object.fromEntries(['save', 'restore', 'translate', 'rotate', 'scale', 'drawImage'].map(name => [name, (...values: unknown[]) => calls.push([name, ...values])]))
  drawMediaProjectVisual(ctx, 'source', 640, 360, 640, 360, transform)
  const position = calls.find(call => call[0] === 'translate')!
  assert.ok(Math.abs(Number(position[1]) - 96) < 1e-10 && Math.abs(Number(position[2]) - 54) < 1e-10)
  assert.deepEqual(calls.find(call => call[0] === 'scale'), ['scale', .3, .3])
  assert.equal('transform' in clip, false)
})

test('each effect only accepts its own parameters, preserves zero and clamps without mutating clips', () => {
  const effects: MediaProjectEffect[] = [{ kind: 'motion-blur', intensity: .7 }, { kind: 'blur', intensity: .5 }]
  const next = setMediaProjectEffectParameter(effects, 'motion-blur', 'angle', 90)
  assert.deepEqual(next[0], { kind: 'motion-blur', intensity: .7, params: { angle: 90, distance: 20 } })
  assert.equal(next[1], effects[1])
  assert.equal(effects[0]!.params, undefined)
  assert.equal(setMediaProjectEffectParameter(effects, 'motion-blur', 'radius', 10), effects)
  assert.equal(setMediaProjectEffectParameter(effects, 'motion-blur', 'angle', NaN), effects)
  assert.equal(setMediaProjectEffectParameter(next, 'motion-blur', 'distance', -20)[0].params.distance, 0)
  assert.equal(setMediaProjectEffectParameter(next, 'motion-blur', 'angle', 400)[0].params.angle, 360)
  for (const [kind, definitions] of Object.entries(MEDIA_PROJECT_EFFECT_PARAMETERS)) for (const [key, range] of Object.entries(definitions)) {
    const result = setMediaProjectEffectParameter([{ kind, intensity: .5 }], kind, key, range.min)
    assert.equal(result[0].params[key], range.min, `${kind}.${key} 的下限（包括0和负值）不能回退成默认值`)
  }
})

test('dedicated parameters map to renderer uniforms and disabled effects do not alter grading', () => {
  const effects: MediaProjectEffect[] = [
    { kind: 'brightness', intensity: .5, params: { value: -80 } },
    { kind: 'contrast', intensity: 1, params: { value: 50 } },
    { kind: 'motion-blur', intensity: .6, params: { angle: 90, distance: 30 } },
    { kind: 'radial-blur', intensity: .8, params: { amount: 50, centerX: 0, centerY: 100 } },
    { kind: 'shadow', intensity: 1, params: { offsetX: -10, offsetY: 0, blur: 0, opacity: 25 } },
  ]
  const result = mediaProjectEffectGrading(effects)
  assert.equal(result.grading.brightness, -40)
  assert.equal(result.grading.contrast, -50)
  assert.deepEqual(result.extras, { fxMotionBlur: .6, fxMotionAngle: Math.PI / 2, fxMotionDistance: 30, fxRadialBlur: .4, fxRadialCenterX: 0, fxRadialCenterY: 1, fxShadow: 1, fxShadowCustom: 1, fxShadowX: -10, fxShadowY: 0, fxShadowBlur: 0, fxShadowOpacity: .25 })
  const disabled = effects.map(effect => ({ ...effect, enabled: false }))
  assert.deepEqual(mediaProjectEffectGrading(disabled), { grading: DEFAULT_COLOR_GRADING, extras: {} })
  assert.equal(hasMediaProjectEffects(disabled), false)
  assert.equal(hasMediaProjectEffects(effects.map(effect => ({ ...effect, intensity: 0 }))), false)
})

test('GPU uniforms reset between clips, use native pixel units and retain alpha when requested', t => {
  const dom = createMarkdownDom()
  t.after(() => dom.close())
  const uniforms = new Map<string, unknown>()
  let attributes: Record<string, unknown> = {}
  const gl = new Proxy({
    MAX_TEXTURE_SIZE: 1, MAX_RENDERBUFFER_SIZE: 2, MAX_VIEWPORT_DIMS: 3, NO_ERROR: 0,
    getParameter: (key: number) => key === 3 ? [4096, 4096] : 4096,
    getShaderParameter: () => true, getProgramParameter: () => true, isContextLost: () => false,
    getError: () => 0, getExtension: () => null,
    getUniformLocation: (_: unknown, key: string) => key,
    uniform1f: (key: string, value: number) => uniforms.set(key, value),
    uniform1i: (key: string, value: number) => uniforms.set(key, value),
    uniform2f: (key: string, x: number, y: number) => uniforms.set(key, [x, y]),
  }, { get: (target: any, key: string) => key in target ? target[key] : key.toUpperCase() === key ? 10 : () => ({}) })
  window.HTMLCanvasElement.prototype.getContext = ((kind: string, options: Record<string, unknown>) => { if (kind === 'webgl2') { attributes = options; return gl } return { clearRect() {}, drawImage() {} } }) as never
  const { ColorGradingRenderer } = loader.load(loader.source('features/design-canvas/color-grading-renderer.ts')) as any
  const renderer = new ColorGradingRenderer(document.createElement('canvas'), { preserveAlpha: true })
  t.after(() => renderer.dispose())
  const source = document.createElement('canvas'); source.width = 640; source.height = 360
  renderer.render(source, 640, 360, DEFAULT_COLOR_GRADING, 0, 320, { fxMotionBlur: 1, fxMotionDistance: 50, fxMotionAngle: Math.PI / 2, fxShadowCustom: 1, fxShadowX: 20 })
  assert.equal(attributes.alpha, true)
  assert.equal(attributes.premultipliedAlpha, false)
  assert.deepEqual(uniforms.get('sourcePixel'), [1 / 640, 1 / 360])
  assert.equal(uniforms.get('fxMotionDistance'), 50)
  assert.equal(uniforms.get('preserveAlpha'), 1)
  renderer.render(source, 640, 360, DEFAULT_COLOR_GRADING, 0, 320)
  assert.equal(uniforms.get('fxMotionBlur'), 0)
  assert.equal(uniforms.get('fxMotionDistance'), -1)
  assert.equal(uniforms.get('fxShadowCustom'), 0)
  assert.equal(uniforms.get('fxShadowX'), 0, '切换片段后投影位置不能泄漏')
})

test('adjust effect controls edit dedicated parameters, toggle, reset and add effects in place', async t => {
  const dom = createMarkdownDom()
  const { MediaProjectAdjustPanel } = loader.load(loader.source('features/design-canvas/MediaProjectAdjustPanel.tsx')) as any
  const { createRoot } = createRequire(import.meta.url)('react-dom/client')
  const host = document.createElement('div'); document.body.append(host)
  const root = createRoot(host)
  let clip: MediaProjectMediaClip = { id: 'clip', kind: 'image', source: 'assets/images/a.png', startMs: 0, durationMs: 3000, effects: [{ kind: 'motion-blur', intensity: .5 }] }
  const render = async () => { await React.act(async () => root.render(React.createElement(MediaProjectAdjustPanel, { clip, onChange(update: (clip: MediaProjectMediaClip) => MediaProjectMediaClip) { clip = update(clip) } }))) }
  t.after(async () => { await React.act(async () => root.unmount()); dom.close() })
  await render()
  await React.act(async () => [...host.querySelectorAll<HTMLButtonElement>('[role="tab"]')].find(tab => tab.textContent === '效果')!.click())
  await React.act(async () => host.querySelector<HTMLButtonElement>('[data-section-id="video-effects"] > button')!.click())
  assert.ok(host.querySelector('[aria-label="运动模糊角度"]'))
  assert.ok(host.querySelector('[aria-label="运动模糊距离"]'))
  const change = async (label: string, value: string) => {
    const input = host.querySelector<HTMLInputElement>(`[aria-label="${label}"]`)!
    await React.act(async () => { Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, 'value')!.set!.call(input, value); input.dispatchEvent(new window.Event('input', { bubbles: true })) })
    await render()
  }
  await change('运动模糊角度', '90')
  assert.equal(clip.effects![0]!.params!.angle, 90)
  await change('运动模糊距离', '0')
  assert.equal(clip.effects![0]!.params!.distance, 0)
  await React.act(async () => host.querySelector<HTMLButtonElement>('[aria-label="停用运动模糊"]')!.click())
  await render()
  assert.equal(clip.effects![0]!.enabled, false)
  assert.equal(host.querySelector<HTMLInputElement>('[aria-label="运动模糊距离"]')!.disabled, true)
  await React.act(async () => host.querySelector<HTMLButtonElement>('[aria-label="启用运动模糊"]')!.click())
  await render()
  assert.equal(clip.effects![0]!.params!.angle, 90, '重新启用保留参数')
  await React.act(async () => host.querySelector<HTMLButtonElement>('[aria-label="重置运动模糊"]')!.click())
  await render()
  assert.deepEqual(clip.effects, [{ kind: 'motion-blur', intensity: .5 }])
  const select = host.querySelector<HTMLButtonElement>('[aria-label="添加效果"]')!
  await React.act(async () => select.click())
  const option = [...document.querySelectorAll<HTMLElement>('[role="option"]')].find(item => item.textContent === '投影')!
  assert.ok(option)
  await React.act(async () => { option.dispatchEvent(new window.MouseEvent('pointerdown', { bubbles: true, button: 0 })); option.click() })
  await render()
  assert.ok(host.querySelector('[aria-label="投影偏移 X"]'))
  assert.ok(host.querySelector('[aria-label="投影模糊"]'))
})

test('日语画中画和色键在阿语下可继续编辑蒙版，保存重开保留素材坐标', async t => {
  const dom = createMarkdownDom()
  const i18n = await initTestI18n('ja-JP', 'ar', 'de-DE')
  const { createRoot } = createRequire(import.meta.url)('react-dom/client')
  const { MediaProjectEditor } = loader.load(loader.source('features/design-canvas/MediaProjectTools.tsx')) as { MediaProjectEditor(props: Record<string, unknown>): React.ReactNode }
  const host = document.createElement('div')
  document.body.append(host)
  const root = createRoot(host)
  t.after(async () => { await React.act(async () => root.unmount()); dom.close() })
  const original: MediaProjectTrack[] = [{ id: 'v', kind: 'video', name: '夜景 / Shot A', clips: [{
    id: 'clip', kind: 'image', source: 'assets/images/لقطة.png', title: 'لقطة / 夜景', startMs: 0, durationMs: 3000,
  }] }]
  let saved: MediaProjectTrack[] = []
  const open = (tracks: MediaProjectTrack[], key: string) => React.act(async () => root.render(React.createElement(MediaProjectEditor, {
    key, sessionId: 's', designPath: 'd', node: { id: 'p', projectKind: 'video', width: 640, height: 360, durationMs: 3000, tracks }, nodes: [],
    onClose() {}, onConfirm(value: MediaProjectTrack[]) { saved = structuredClone(value) },
  })))
  const get = <E extends HTMLElement = HTMLButtonElement>(selector: string) => {
    const el = host.querySelector<E>(selector)
    assert.ok(el, selector)
    return el
  }
  const click = (selector: string) => React.act(async () => get(selector).click())
  const section = (id: string) => click(`[data-section-id="${id}"] > button`)
  const inspect = async () => {
    await click('[data-media-clip="clip"]')
    await click('#adjust-tab-effects')
    await section('pip')
    await section('green-screen')
    await section('masking')
  }
  await open(original, 'first')
  await inspect()
  await click('[aria-label="ピクチャーインピクチャー：右上"]')
  await click('[aria-label="クロマキーを有効にする"]')
  await click('[aria-label="キーの色：青"]')
  await click('[aria-label="長方形マスクを追加"]')
  await click('[data-mask-id] button[aria-expanded]')
  const id = get('[data-mask-id]').dataset.maskId
  const point = get<HTMLInputElement>('[data-mask-id] input[aria-label$="X 座標"]')
  point.focus()
  await React.act(async () => { await i18n.changeLanguage('ar') })
  assert.equal(document.activeElement, point)
  assert.equal(point.dir, 'ltr')
  assert.equal(point.getAttribute('aria-label'), i18n.t('mediaInspector.fx.mask.point', { index: 1, point: 1, axis: 'X' }))
  assert.equal(get('.media-project-pip-presets [aria-pressed="true"]').textContent, 'أعلى اليمين')
  await React.act(async () => {
    Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, 'value')!.set!.call(point, '0.26')
    point.dispatchEvent(new window.Event('input', { bubbles: true }))
  })
  await click('.media-project-topbar-actions > button')
  const clip = saved[0]!.clips[0] as MediaProjectMediaClip
  assert.equal(clip.title, 'لقطة / 夜景')
  assert.equal(clip.source, 'assets/images/لقطة.png')
  assert.equal(saved[0]!.name, original[0]!.name)
  assert.deepEqual([clip.transform!.x, clip.transform!.scaleX, clip.transform!.scaleY], [.85, .3, .3])
  assert.ok(Math.abs(clip.transform!.y - .15) < 1e-12)
  assert.deepEqual(clip.chromaKey, { enabled: true, keyColor: { r: 0, g: 0, b: 1 }, tolerance: .3, edgeSoftness: .1, spillSuppression: .5 })
  assert.deepEqual(clip.masks, [{ id, shape: 'rectangle', inverted: false, expansion: 0, feathering: 0, opacity: 1, points: [{ x: .26, y: .25 }, { x: .75, y: .75 }] }])
  await React.act(async () => { await i18n.changeLanguage('de-DE') })
  await open(saved, 'reopened')
  await inspect()
  assert.equal(get('.media-project-pip-presets [aria-pressed="true"]').textContent, 'Oben rechts')
  assert.equal(get('[aria-label="Schlüsselfarbe: Blau"]').getAttribute('aria-pressed'), 'true')
  assert.equal(get('[data-mask-id]').dataset.maskId, id)
  await click('[data-mask-id] button[aria-expanded]')
  assert.equal(get<HTMLInputElement>('[aria-label="Maske 1, Punkt 1, X-Koordinate"]').value, '0.26')
  assert.equal(get('[aria-label="Maske 1, Punkt 1, X-Koordinate"]').getAttribute('aria-valuetext'), '0,26')
})
