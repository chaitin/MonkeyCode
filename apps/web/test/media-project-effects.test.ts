/**
 * [INPUT]: 依赖媒体实现、源码加载器和显式宿主替身。
 * [OUTPUT]: 验证效果目录、参数和画面预览。
 * [POS]: 媒体功能回归；纯计算用例不读取真实宿主。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
import test, { before } from 'node:test'
import assert from 'node:assert/strict'
import { createRequire } from 'node:module'
import { readFileSync } from 'node:fs'
import * as React from 'react'
import { createSourceLoader, initTestI18n } from './helpers/load-source.ts'
import { createMarkdownDom } from './helpers/markdown-dom.ts'

let i18n: Awaited<ReturnType<typeof initTestI18n>>
before(async () => { i18n = await initTestI18n('zh-CN', 'fr-FR') })

const loader = createSourceLoader({ '@/services/host': { windowTarget: () => null, host: {} },
  '@/services/acp': { connect: async () => ({ request: async () => ({}) }) },
  '@/services/design': { designCall: async () => ({}) },
  './AudioNodeContent': { AudioClipWaveform: () => null },
})
const { MEDIA_PROJECT_EFFECT_GROUPS, MEDIA_PROJECT_EFFECTS, MEDIA_PROJECT_EFFECT_DEFAULT_INTENSITY, toggleMediaProjectEffect, setMediaProjectEffectIntensity, mediaProjectEffectGrading, hasMediaProjectEffects, mediaProjectEffectPreviewClip, mediaProjectEffectPreviewTime, mediaProjectEffectPreviewProgress, applyMediaProjectEffect, applyMediaProjectEffectToClip, isMediaProjectEffectKind, mediaProjectEffectDropTarget, MEDIA_PROJECT_EFFECT_DRAG_TYPE } = loader.load(loader.source('features/design-canvas/media-project-effects.ts')) as any
const { MediaProjectEffectsPanel } = loader.load(loader.source('features/design-canvas/MediaProjectEffectsPanel.tsx')) as { MediaProjectEffectsPanel(props: Record<string, unknown>): React.ReactNode }

test('效果与转场沿用素材卡片的圆角预览和无底色文字布局', () => {
  const css = readFileSync(new URL('../src/features/design-canvas/design-canvas.css', import.meta.url), 'utf8')
  const rule = (selector: string) => css.split('\n').find(line => line.startsWith(`${selector} {`)) ?? ''
  const effectThumb = rule('.media-project-effect-thumb')
  const sourceCover = rule('.media-project-source-cover')
  for (const property of ['aspect-ratio:16 / 9', 'border:1px solid var(--border)', 'border-radius:6px']) {
    assert.ok(effectThumb.includes(property), `效果和转场预览应使用 ${property}`)
    assert.ok(sourceCover.includes(property), `素材预览应使用 ${property}`)
  }
  assert.match(rule('.media-project-editor button.media-project-effect-card'), /gap:4px; padding:0; border:0; border-radius:0; background:transparent/)
  assert.match(rule('.media-project-effect-card > strong'), /font-size:var\(--text-xs\); font-weight:var\(--weight-regular\); line-height:1\.6/)
  assert.match(css, /button:not\(\.media-project-clip\):not\(\.media-project-source-card\):not\(\.media-project-effect-card\):hover:not\(:disabled\)/, '卡片不应继承通用按钮的灰色悬浮背景')
  assert.doesNotMatch(css, /\.media-project-transition-card[^{}]*\{/, '转场应复用效果卡片布局，不再添加包围文字的灰底边框')
})

test('effect catalogue groups the reference effects with unique kinds', () => {
  const kinds = MEDIA_PROJECT_EFFECTS.map((item: { kind: string }) => item.kind)
  assert.equal(new Set(kinds).size, kinds.length, '效果 kind 不应重复')
  assert.deepEqual(MEDIA_PROJECT_EFFECT_GROUPS.map((group: { id: string }) => i18n.t('mediaInspector.fx.catalog.' + group.id)), ['基础', '风格', '模糊与锐化', '动态模糊', '光效'])
  assert.deepEqual(kinds.map((kind: string) => i18n.t('mediaInspector.fx.names.' + kind)), ['亮度', '对比度', '饱和度', '暖色', '冷色', '复古', '黑白', '反转', '模糊', '锐化', '颗粒', '暗角', '辉光', '运动模糊', '径向模糊', '色差', '投影'])
  for (const item of MEDIA_PROJECT_EFFECTS) {
    assert.ok(i18n.exists('mediaInspector.fx.descriptions.' + item.kind))
    assert.equal(item.swatch.length, 2)
  }
})

test('effect previews prefer the selected visual clip and sample inside its trimmed source window', () => {
  const first = { id: 'first', kind: 'video', source: 'story.mp4', sourceStartMs: 0, durationMs: 4_000 }
  const second = { ...first, id: 'second', sourceStartMs: 4_000 }
  const audio = { id: 'audio', kind: 'audio' }
  const tracks = [{ kind: 'audio', clips: [audio] }, { kind: 'video', clips: [first, second] }]
  assert.equal(mediaProjectEffectPreviewClip(tracks, second), second)
  assert.equal(mediaProjectEffectPreviewClip(tracks, audio), first)
  assert.equal(mediaProjectEffectPreviewClip(tracks), first)
  assert.equal(mediaProjectEffectPreviewClip([{ clips: [audio] }]), undefined)
  assert.equal(mediaProjectEffectPreviewTime(first), 100)
  assert.equal(mediaProjectEffectPreviewTime(second), 4_100)
  assert.equal(mediaProjectEffectPreviewTime({ sourceStartMs: 500, durationMs: 40 }), 520)
  assert.deepEqual([0, 450, 900, 1_350, 1_800, 2_250].map(mediaProjectEffectPreviewProgress), [0, .5, 1, .5, 0, .5])
})

test('toggling effects keeps catalogue order and a stable default intensity', () => {
  let effects = toggleMediaProjectEffect(undefined, 'vignette')
  assert.deepEqual(effects, [{ kind: 'vignette', intensity: MEDIA_PROJECT_EFFECT_DEFAULT_INTENSITY }])
  effects = toggleMediaProjectEffect(effects, 'brightness')
  // 后点的「亮度」排在目录靠前位置，顺序由目录决定而不是点击顺序。
  assert.deepEqual(effects.map((item: { kind: string }) => item.kind), ['brightness', 'vignette'])
  effects = toggleMediaProjectEffect(effects, 'brightness')
  assert.deepEqual(effects.map((item: { kind: string }) => item.kind), ['vignette'], '再次点击同一效果应移除')
  const clamped = setMediaProjectEffectIntensity(toggleMediaProjectEffect(undefined, 'blur'), 'blur', 5)
  assert.equal(clamped[0].intensity, 1)
  assert.equal(setMediaProjectEffectIntensity(clamped, 'blur', -1)[0].intensity, 0)
})

test('applying an effect is idempotent and only visual unlocked clips accept drops', () => {
  const effects = [{ kind: 'brightness', intensity: .8 }]
  assert.equal(applyMediaProjectEffect(effects, 'brightness'), effects, '重复应用不移除或重置已有强度')
  assert.deepEqual(applyMediaProjectEffect(undefined, 'brightness'), [{ kind: 'brightness', intensity: .5 }])
  assert.equal(isMediaProjectEffectKind('brightness'), true)
  assert.equal(isMediaProjectEffectKind('not-an-effect'), false)
  const clip = { id: 'clip', kind: 'image', source: 'one.png', startMs: 1_000, durationMs: 2_000 }
  const track = { id: 'track', kind: 'video', clips: [clip] }
  assert.equal(mediaProjectEffectDropTarget(track, 1_500), clip)
  assert.equal(mediaProjectEffectDropTarget(track, 500), undefined)
  assert.equal(mediaProjectEffectDropTarget(track, 3_000), undefined)
  assert.equal(mediaProjectEffectDropTarget({ ...track, locked: true }, 1_500), undefined)
  assert.equal(mediaProjectEffectDropTarget({ ...track, kind: 'audio' }, 1_500), undefined)
  assert.deepEqual(applyMediaProjectEffectToClip([track], 'track', 'clip', 'brightness')[0].clips[0].effects, [{ kind: 'brightness', intensity: .5 }])
  const locked = { ...track, locked: true }
  assert.equal(applyMediaProjectEffectToClip([locked], 'track', 'clip', 'brightness')[0], locked)
})

test('all effects restore the original grading when intensity is zero', () => {
  const original = mediaProjectEffectGrading([])
  for (const item of MEDIA_PROJECT_EFFECTS) {
    const preview = mediaProjectEffectGrading([{ kind: item.kind, intensity: 0 }])
    const normalized = Object.fromEntries(Object.entries(preview.grading).map(([key, value]) => [key, value === 0 ? 0 : value]))
    assert.deepEqual(normalized, original.grading, `${item.kind} 的强度0必须还原原画面`)
    assert.ok(Object.values(preview.extras).every(value => value === 0), `${item.kind} 的额外着色器通道也必须归零`)
  }
})

test('effects map onto the shared grading and shader channels', () => {
  assert.equal(hasMediaProjectEffects(undefined), false)
  assert.equal(hasMediaProjectEffects([]), false)
  assert.equal(hasMediaProjectEffects(toggleMediaProjectEffect(undefined, 'warm')), true)
  const base = mediaProjectEffectGrading(undefined)
  // 无效果时不能改动默认调色，否则等于给所有片段加了一层滤镜。
  assert.deepEqual(base.grading, mediaProjectEffectGrading([]).grading)
  assert.deepEqual(base.extras, {})

  const warm = mediaProjectEffectGrading([{ kind: 'warm', intensity: 0.5 }])
  assert.equal(warm.grading.temperature, 50)
  assert.equal(mediaProjectEffectGrading([{ kind: 'cool', intensity: 0.5 }]).grading.temperature, -50)
  const vintage = mediaProjectEffectGrading([{ kind: 'vintage', intensity: 1 }])
  assert.ok(vintage.grading.saturation < 0 && vintage.grading.tint > 0, '复古应同时降饱和并偏色')
  // 黑白按强度去色；拉满时压到最低饱和，且不受叠加顺序影响。
  assert.equal(mediaProjectEffectGrading([{ kind: 'mono', intensity: .5 }]).grading.saturation, -50)
  assert.equal(mediaProjectEffectGrading([{ kind: 'saturation', intensity: 1 }, { kind: 'mono', intensity: .5 }]).grading.saturation, 0)
  assert.equal(mediaProjectEffectGrading([{ kind: 'saturation', intensity: 1 }, { kind: 'mono', intensity: 0 }]).grading.saturation, 100)
  assert.equal(mediaProjectEffectGrading([{ kind: 'saturation', intensity: 1 }, { kind: 'mono', intensity: 1 }]).grading.saturation, -100)
  assert.equal(mediaProjectEffectGrading([{ kind: 'mono', intensity: 1 }, { kind: 'saturation', intensity: 1 }]).grading.saturation, -100)
  // 着色器专属通道只走 extras，不污染调色参数。
  const extras = mediaProjectEffectGrading([{ kind: 'invert', intensity: 0.3 }, { kind: 'motion-blur', intensity: 0.6 }, { kind: 'radial-blur', intensity: 0.7 }, { kind: 'chromatic', intensity: 0.8 }, { kind: 'shadow', intensity: 0.9 }]).extras
  assert.deepEqual(extras, { fxInvert: 0.3, fxMotionBlur: 0.6, fxRadialBlur: 0.7, fxChromatic: 0.8, fxShadow: 0.9 })
  assert.deepEqual(mediaProjectEffectGrading([{ kind: 'invert', intensity: 0.3 }]).grading, base.grading, '着色器通道不应改动调色参数')
})

test('effects panel searches, groups, applies and explains why it is disabled', async t => {
  const dom = createMarkdownDom()
  const { createRoot } = createRequire(import.meta.url)('react-dom/client')
  const container = document.createElement('div')
  document.body.append(container)
  const root = createRoot(container)
  t.after(async () => { await React.act(async () => root.unmount()); dom.close() })
  const toggled: string[] = []
  const render = async (props: Record<string, unknown>) => { await React.act(async () => root.render(React.createElement(MediaProjectEffectsPanel, props))) }
  await render({ effects: [], disabled: true, reason: '先在时间轴选中一个视频、图片片段', onApply: (kind: string) => toggled.push(kind) })
  assert.deepEqual([...container.querySelectorAll('.media-project-effect-group h4')].map(item => item.textContent), ['基础', '风格', '模糊与锐化', '动态模糊', '光效'])
  assert.equal(container.querySelectorAll('.media-project-effect-card').length, 17)
  const warm = () => container.querySelector<HTMLButtonElement>('[aria-label="应用效果 暖色"]')!
  assert.match(warm().title, /拖到片段上以应用 · 双击应用到已选片段/)
  assert.match(warm().title, /先在时间轴选中/)
  assert.equal(container.querySelector('.media-project-library-hint'), null, '不再占用底部空间展示使用说明')
  assert.equal(warm().getAttribute('aria-disabled'), 'true')
  assert.equal(warm().draggable, true, '没有选中片段仍可拖拽到目标片段')
  await React.act(async () => warm().dispatchEvent(new window.MouseEvent('dblclick', { bubbles: true })))
  assert.deepEqual([...toggled], [], '无有效选中片段时双击不能应用')
  const values = new Map<string, string>()
  const transfer = { setData: (type: string, value: string) => values.set(type, value), effectAllowed: '' }
  const startDrag = async () => {
    const event = new window.Event('dragstart', { bubbles: true, cancelable: true })
    Object.defineProperty(event, 'dataTransfer', { value: transfer })
    await React.act(async () => warm().dispatchEvent(event))
    return event
  }
  await startDrag()
  assert.equal(values.get(MEDIA_PROJECT_EFFECT_DRAG_TYPE), 'warm')
  assert.equal(transfer.effectAllowed, 'copy')
  // 搜索按名称与描述过滤；受控输入必须走原生 setter 才会触发 onChange。
  const search = container.querySelector<HTMLInputElement>('[aria-label="搜索效果"]')!
  const setter = Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, 'value')!.set!
  await React.act(async () => { setter.call(search, '拖影'); search.dispatchEvent(new window.Event('input', { bubbles: true })) })
  assert.deepEqual([...container.querySelectorAll('.media-project-effect-card strong')].map(item => item.textContent), ['运动模糊', '径向模糊'])
  assert.deepEqual([...container.querySelectorAll('.media-project-effect-group h4')].map(item => item.textContent), ['动态模糊'])
  await React.act(async () => { setter.call(search, '不存在的效果'); search.dispatchEvent(new window.Event('input', { bubbles: true })) })
  assert.equal(container.querySelectorAll('.media-project-effect-card').length, 0)
  assert.match(container.textContent ?? '', /没有找到「不存在的效果」相关的效果/)
  await React.act(async () => { setter.call(search, ''); search.dispatchEvent(new window.Event('input', { bubbles: true })) })
  assert.equal(container.querySelectorAll('.media-project-effect-card').length, 17)

  await render({ effects: [], disabled: false, reason: '', onApply: (kind: string) => toggled.push(kind) })
  await React.act(async () => warm().click())
  assert.deepEqual([...toggled], [], '单击不应用效果')
  await React.act(async () => warm().dispatchEvent(new window.MouseEvent('dblclick', { bubbles: true })))
  assert.deepEqual([...toggled], ['warm'])
  await render({ effects: [{ kind: 'warm', intensity: 0.4 }], disabled: false, reason: '', onApply: (kind: string) => toggled.push(kind) })
  assert.equal(warm().getAttribute('aria-pressed'), 'true')
  await React.act(async () => warm().dispatchEvent(new window.KeyboardEvent('keydown', { key: 'Enter', bubbles: true })))
  assert.deepEqual([...toggled], ['warm', 'warm'], '键盘也能应用效果')
  await render({ effects: [], disabled: true, dragDisabled: true, reason: '工程已锁定', onApply: (kind: string) => toggled.push(kind) })
  assert.equal(warm().draggable, false)
  assert.equal((await startDrag()).defaultPrevented, true)
  search.focus()
  await React.act(async () => { await i18n.changeLanguage('fr-FR') })
  assert.equal(document.activeElement, search)
  assert.equal(search.getAttribute('aria-label'), 'Rechercher des effets')
  await React.act(async () => { setter.call(search, 'TRAÎNÉES'); search.dispatchEvent(new window.Event('input', { bubbles: true })) })
  assert.deepEqual([...container.querySelectorAll('.media-project-effect-card strong')].map(item => item.textContent), ['Flou de mouvement'])
  await render({ effects: [], disabled: false, reason: '', onApply: (kind: string) => toggled.push(kind) })
  await React.act(async () => container.querySelector('button.media-project-effect-card')!.dispatchEvent(new window.MouseEvent('dblclick', { bubbles: true })))
  assert.equal(toggled.at(-1), 'motion-blur')
})
