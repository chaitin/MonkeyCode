/** [INPUT]: 真实媒体配置预设、视频输入框与 JSDOM。
 * [OUTPUT]: 验证 Agnes 创建模式符合服务端契约、默认值合法、30 秒、音频、十张参考图和条件式空提示词。
 * [POS]: 个人媒体模型从设置能力到画布提交的交互回归。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
import assert from 'node:assert/strict'
import { createRequire } from 'node:module'
import test from 'node:test'
import * as React from 'react'
import { videoParameterAllowed, videoParameterConstraint } from '@monkeyai/protocol'
import { MEDIA_MODEL_PRESETS, userVideoConfig } from '../src/features/settings/media-models.ts'
import { createMarkdownDom } from './helpers/markdown-dom.ts'
import { createSourceLoader, initTestI18n } from './helpers/load-source.ts'

test('every media preset has valid mode defaults and only management fields are submitted', () => {
  assert.equal(MEDIA_MODEL_PRESETS.filter(preset => preset.kind === 'image').length, 4)
  assert.equal(MEDIA_MODEL_PRESETS.filter(preset => preset.kind === 'video').length, 6)
  for (const preset of MEDIA_MODEL_PRESETS) {
    if (!preset.video) continue
    for (const mode of preset.video.modes) {
      const values = preset.video.defaults[mode]!
      for (const definition of preset.video.params) {
        const constraint = videoParameterConstraint(preset.video, mode, definition.name, values)!
        assert.ok(videoParameterAllowed(values[definition.name], definition, constraint), `${preset.id}/${mode}/${definition.name}`)
      }
    }
    const input = userVideoConfig(preset.video)
    assert.deepEqual(Object.keys(input), ['modes', 'defaults'])
  }
})

test('Agnes creation only enables server-supported modes and MiniMax keeps last-frame support', () => {
  // 依据 MonkeyCode internal/model/video.go 的 VideoCapabilitiesFor，独立核对提交契约。
  const supportedModes = ['text_to_video', 'image_to_video', 'first_last_to_video', 'reference_image_to_video']
  for (const id of ['agnes-video', 'agnes-video-flash']) {
    const preset = MEDIA_MODEL_PRESETS.find(preset => preset.id === id)!
    const input = userVideoConfig(preset.video!)
    assert.deepEqual(input.modes, supportedModes, `${id}: 服务端不接受单独尾帧生成`)
    assert.deepEqual(Object.keys(input.defaults), supportedModes, `${id}: 默认参数不能包含未开放模式`)
  }
  const minimax = MEDIA_MODEL_PRESETS.find(preset => preset.id === 'minimax-video')!
  assert.ok(userVideoConfig(minimax.video!).modes.includes('last_frame_to_video'))
})

test('video constraints intersect mode rules and preserve zero-based integer steps', () => {
  assert.equal(videoParameterAllowed(6, { type: 'integer' }, { min: 5, max: 10, step: 2 }), true)
  assert.equal(videoParameterAllowed(7, { type: 'integer' }, { min: 5, max: 10, step: 2 }), false)
  const preset = MEDIA_MODEL_PRESETS.find(preset => preset.id === 'grok-video')!
  assert.deepEqual(videoParameterConstraint(preset.video, 'reference_image_to_video', 'resolution')?.choices, ['720p', '480p'])
  assert.deepEqual(videoParameterConstraint(preset.video, 'image_to_video', 'aspect_ratio')?.choices, ['adaptive'])
  const constrained = { ...preset.video!, params: [{ name: 'duration_seconds', type: 'integer', min: 1, max: 30, step: 2 }], limits: { text_to_video: { duration_seconds: { step: 4 } } }, param_rules: [{ when: { modes: ['text_to_video' as const] }, name: 'duration_seconds', step: 2 }] }
  assert.equal(videoParameterConstraint(constrained, 'text_to_video', 'duration_seconds')?.step, 4)
})

test('Seedance canvas submits 30 seconds, explicit audio false, and more than nine references without a prompt', async t => {
  await initTestI18n('zh-CN')
  const dom = createMarkdownDom()
  const { createRoot } = createRequire(import.meta.url)('react-dom/client')
  const loader = createSourceLoader({
    '@/services/acp': { connect: async () => ({ request: async () => ({ url: 'https://media.example/frame.png' }) }) },
    '@/services/design': { designCall: async () => ({}) },
    '@hugeicons/react': { HugeiconsIcon: () => null },
    '@hugeicons/core-free-icons': { Maximize01Icon: {}, Minimize01Icon: {} },
    '@monkeyai/ui/components/button': { Button: ({ children, ...props }: any) => React.createElement('button', props, children) },
  })
  const { VideoPromptComposer } = loader.load(loader.source('features/design-canvas/VideoTools.tsx'))
  const preset = MEDIA_MODEL_PRESETS.find(preset => preset.id === 'seedance-2.5')!
  const model = { id: 'personal-seedance', display_name: '我的 Seedance', kind: 'video', ready: true, video_config: { ...preset.video, references: [{ role: 'reference_image', max_count: 30 }], reference_modes: [], prompt_max_characters: 2000, prompt_required_when: [{ modes: ['text_to_video'] }] } }
  const node = { id: 'video', type: 'video', empty: true, x: 0, y: 0, width: 800, height: 450, zIndex: 0, parameters: { model: model.id, durationSeconds: 30 } }
  const frames = Array.from({ length: 10 }, (_, index) => ({ id: `f${index}`, title: `frame${index}`, sourcePath: `frames/${index}.png` }))
  const submissions: any[][] = []
  const container = document.createElement('div')
  document.body.append(container)
  const root = createRoot(container)
  t.after(async () => { await React.act(async () => root.unmount()); container.remove(); dom.close() })
  await React.act(async () => root.render(React.createElement(VideoPromptComposer, { sessionId: 'session', node, models: [model], frameOptions: frames, onSubmit: async (...args: any[]) => { submissions.push(args) } })))
  const click = async (selector: string, parent: ParentNode = container) => {
    const target = parent.querySelector<HTMLElement>(selector)
    assert.ok(target, selector)
    await React.act(async () => target.click())
  }
  await click('.design-video-settings-trigger')
  assert.equal(container.querySelector<HTMLInputElement>('[aria-label="视频时长"]')!.max, '30')
  await click('[aria-label="生成音频"]')
  assert.equal(container.querySelector('[aria-label="生成音频"]')!.getAttribute('aria-checked'), 'false')
  await click('[role="tab"]')
  await click('.design-video-settings-trigger')
  for (const frame of frames) {
    await click('[aria-label="添加参考素材"]')
    await click(`[role="option"][aria-label="${frame.title}"]`, document)
  }
  assert.equal(container.querySelectorAll('.design-video-frame-slot.has-frame').length, 10)
  assert.equal(container.querySelector<HTMLButtonElement>('[type="submit"]')!.disabled, false, 'Seedance reference mode allows an empty prompt')
  await React.act(async () => container.querySelector('form')!.dispatchEvent(new window.Event('submit', { bubbles: true, cancelable: true })))
  assert.equal(submissions.length, 1)
  assert.equal(submissions[0]![0], '')
  assert.deepEqual(submissions[0]![1], { model: model.id, aspectRatio: 'adaptive', resolution: '720p', durationSeconds: 30, generateAudio: false })
  assert.equal(submissions[0]![2].mode, 'reference_image_to_video')
  assert.equal(submissions[0]![2].references.length, 10)
})
