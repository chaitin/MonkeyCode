/**
 * [INPUT]: 载入真实桌面词表、视频模型配置与脚本附件，捕获生成请求。
 * [OUTPUT]: 核对画面绑定、种子、音频选项和时长，检查切换语言后的请求。
 * [POS]: 视频生成输入框的 DOM 回归。模型由本地样例提供。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
import test, { type TestContext } from 'node:test'
import assert from 'node:assert/strict'
import { createRequire } from 'node:module'
import * as React from 'react'
import { createMarkdownDom } from './helpers/markdown-dom.ts'
import { createSourceLoader, initTestI18n } from './helpers/load-source.ts'

async function setup(t: TestContext) {
  const i18n = await initTestI18n('zh-CN', 'ja-JP', 'ar')
  const dom = createMarkdownDom()
  const { createRoot } = createRequire(import.meta.url)('react-dom/client')
  const loader = createSourceLoader({
    '@/services/acp': { connect: async () => ({ request: async () => ({}) }) },
    '@hugeicons/react': { HugeiconsIcon: () => null }, '@hugeicons/core-free-icons': {},
    '@monkeyai/ui/components/button': { Button: ({ children, ...props }: any) => React.createElement('button', props, children) },
  })
  const { VideoPromptComposer } = loader.load(loader.source('features/design-canvas/VideoTools.tsx'))
  const container = document.createElement('div')
  document.body.append(container)
  const root = createRoot(container)
  t.after(async () => { await React.act(async () => root.unmount()); container.remove(); dom.close() })
  const node = { id: 'video', type: 'video', empty: true, x: 0, y: 0, width: 800, height: 450, zIndex: 0 }
  const model = { id: 'model', kind: 'video', ready: true, display_name: '参考模型', video_config: { modes: ['text_to_video', 'reference_image_to_video', 'first_last_to_video'], params: [], defaults: {}, prompt_max_characters: 2000 } }
  const submissions: any[] = []
  const render = async (props: any) => React.act(async () => root.render(React.createElement(VideoPromptComposer, { sessionId: 's', node, models: [model], onSubmit: (...args: any[]) => { submissions.push(args) }, ...props })))
  const click = async (button: Element | null | undefined) => { assert.ok(button); await React.act(async () => (button as HTMLButtonElement).click()) }
  const attach = async () => {
    await click(container.querySelector('[aria-label="添加参考素材"]'))
    await click(document.querySelector('[role="option"][aria-label="分镜 01"]'))
  }
  const match = () => click([...container.querySelectorAll('button')].find(button => button.textContent === '按脚本匹配参考图'))
  const submit = () => container.querySelector<HTMLButtonElement>('[type="submit"]')!
  return { i18n, container, model, render, click, attach, match, submit, submissions }
}

const image = (id: string) => ({ id, title: id, sourcePath: `.monkeyai/design/c/assets/images/${id}.png` })
const slot = (id: string, purpose = '身份', order = 1) => `REF-${id}（顺序：${order}）· assets/images/${id}.png《${id}》（用途：${purpose}；控制：本镜；不得控制：其他状态）`
const script = (references: string) => [{ id: 'shot', title: '分镜 01', content: `## 分镜 01\n- 输入参考图：${references}\n- 生成时长状态：管理备注\n### 可复制提示词\n> 猫从左侧走向灶口。\n> 保留环境声。` }]

test('video prompt composer shares conversation controls and keeps add before frame attachments', async t => {
  const f = await setup(t)
  await f.render({})
  const form = f.container.querySelector('form')!
  assert.ok(form.matches('.conversation-composer[data-canvas-layout] > .composer-frame'))
  assert.ok(form.querySelector('button[type="submit"].composer-send'))
  const slots = form.querySelector('.design-video-frame-slots')!
  assert.ok(slots.firstElementChild?.matches('.design-video-add.composer-attachment'), '所有生成方式的加号固定在附件行左上角')
  await f.click(form.querySelector('.design-video-settings-trigger'))
  await f.click(form.querySelector('[role="tab"]:last-child'))
  assert.ok(slots.firstElementChild?.matches('.design-video-add.composer-attachment'), '首尾帧模式不把加号挤到帧槽之后')
})

test('script references are matched in slot order and required scene bindings cannot be omitted', async t => {
  const f = await setup(t)
  const props = { textOptions: script(`${slot('room', '地理')}；${slot('cat', '身份', 2)}`), frameOptions: [image('cat'), image('unused-girl'), image('room')] }
  await f.render(props)
  await f.attach()
  assert.ok(f.container.querySelector('form > .design-video-reference-summary'), '参考核对状态独立占行，不挤入绝对定位的字数栏')
  assert.equal(f.container.querySelectorAll('.design-video-composer-meta').length, 1)
  assert.equal(f.submit().disabled, true, '仅挂脚本不能冒充已挂载参考图')
  assert.match(f.container.querySelector('[role="alert"]')!.textContent!, /脚本参考未挂载：room/)
  await React.act(async () => f.container.querySelector('form')!.dispatchEvent(new window.Event('submit', { bubbles: true, cancelable: true })))
  assert.equal(f.submissions.length, 0)
  await f.match()
  assert.equal(f.submit().disabled, false)
  assert.deepEqual([...f.container.querySelectorAll('.design-video-frame-slot')].map(button => button.getAttribute('title')), ['room', 'cat'])
  await f.click(f.container.querySelector('[aria-label="移除参考图 room"]'))
  assert.equal(f.submit().disabled, true, '手动移除必要参考后必须重新核对')
  await f.match()
  await f.click(f.submit())
  assert.equal(f.submissions[0][0], '猫从左侧走向灶口。\n保留环境声。')
  assert.deepEqual(f.submissions[0][2], { mode: 'reference_image_to_video', references: [{ role: 'reference_image', sourcePath: image('room').sourcePath }, { role: 'reference_image', sourcePath: image('cat').sourcePath }] })
  assert.equal(f.container.querySelectorAll('.design-video-text-attachment').length, 0)
})

test('missing references and unsupported model capacity block matching without partial substitutions', async t => {
  const f = await setup(t)
  const texts = script(`${slot('cat')}；${slot('room', '地理', 2)}`)
  await f.render({ textOptions: texts, frameOptions: [image('cat')] })
  await f.attach()
  await f.match()
  assert.equal(f.submit().disabled, true)
  assert.match(f.container.querySelector('[role="alert"]')!.textContent!, /缺少参考图.*room/)
  assert.equal(f.container.querySelectorAll('.design-video-frame-slot').length, 0, '缺图时不只挂部分图片然后继续')
  await f.render({ textOptions: texts, frameOptions: [image('cat'), image('room')], models: [{ ...f.model, video_config: { ...f.model.video_config, references: [{ role: 'reference_image', max_count: 1 }] } }] })
  await f.match()
  assert.match(f.container.querySelector('[role="alert"]')!.textContent!, /无法完整挂载/)
  assert.equal(f.submit().disabled, true)
})

test('declared start and end images select the matching frame mode instead of reversing roles', async t => {
  const f = await setup(t)
  await f.render({ textOptions: script(`${slot('start', '起始帧')}；${slot('end', '结束帧', 2)}`), frameOptions: [image('end'), image('start')] })
  await f.attach()
  await f.match()
  assert.equal(f.container.querySelector('[aria-label="配置首帧"]')!.getAttribute('title'), 'start')
  assert.equal(f.container.querySelector('[aria-label="配置尾帧"]')!.getAttribute('title'), 'end')
  assert.equal(f.submit().disabled, false)
  await f.click(f.submit())
  assert.deepEqual(f.submissions[0][2], { mode: 'first_last_to_video', references: [{ role: 'first_frame', sourcePath: image('start').sourcePath }, { role: 'last_frame', sourcePath: image('end').sourcePath }] })
})

test('旧脚本在日语与阿语下提交相同正文、时长和首尾帧，选择器随语言更新', async t => {
  const f = await setup(t)
  const original = script(`${slot('start', '起始帧')}；${slot('end', '结束帧', 2)}`)[0]!
  const note = { ...original, title: 'EP-01 · مشهد', content: original.content.replace('- 输入参考图', '- 时长：8 秒\n- 输入参考图') }
  const plain = { id: 'notes', title: 'My notes', content: '窓辺の光 · ضوء الصباح' }
  const model = { ...f.model, video_config: { ...f.model.video_config, params: [{ name: 'duration_seconds', type: 'integer', min: 1, max: 10 }] } }
  const props = { models: [model], textOptions: [note, plain], frameOptions: [image('end'), image('start')] }
  for (const locale of ['ja-JP', 'ar']) {
    await f.render(props)
    await f.click(f.container.querySelector('.design-video-add'))
    await React.act(async () => { await f.i18n.changeLanguage(locale) })
    const list = document.querySelector('.design-video-frame-picker')!
    assert.equal(list.getAttribute('aria-label'), f.i18n.t('videoEdit.materials.picker'))
    await f.click(list.querySelector('[aria-label="EP-01 · مشهد"]'))
    await f.click(f.container.querySelector('.design-video-add'))
    await f.click(document.querySelector('[role="option"][aria-label="My notes"]'))
    await f.click(f.container.querySelector('.design-video-reference-summary button'))
    const first = f.container.querySelector<HTMLButtonElement>('.design-video-frame-slot[title="start"]')!
    assert.equal(first.getAttribute('aria-label'), f.i18n.t('videoEdit.materials.configureFirst'))
    await f.click(f.submit())
  }
  const expected = ['猫从左侧走向灶口。\n保留环境声。\n\n' + plain.content, { model: 'model', durationSeconds: 8 }, {
    mode: 'first_last_to_video', references: [{ role: 'first_frame', sourcePath: image('start').sourcePath }, { role: 'last_frame', sourcePath: image('end').sourcePath }],
  }]
  assert.deepEqual(f.submissions, [expected, expected])
})

test('已打开的错误提示随语言更新，缺失路径和当前草稿保留原值', async t => {
  const f = await setup(t)
  const note = script(slot('not-on-canvas'))[0]!
  await f.render({ textOptions: [note], frameOptions: [] })
  await f.attach()
  await f.match()
  await React.act(async () => { await f.i18n.changeLanguage('ar') })
  const path = 'assets/images/not-on-canvas.png'
  assert.equal(f.container.querySelector('[role="alert"]')!.textContent, f.i18n.t('videoEdit.bindings.missing', { title: note.title, path }))
  assert.equal(f.submit().disabled, true)
  assert.deepEqual(f.submissions, [])
  await f.render({ textOptions: [note], frameOptions: [image('not-on-canvas')] })
  await f.click(f.container.querySelector('.design-video-reference-summary button'))
  assert.equal(f.submit().disabled, false)
})

test('script task duration is selected when legal and cannot silently drift after parameter changes', async t => {
  const f = await setup(t)
  const textOptions = script(slot('cat')).map(text => ({ ...text, content: text.content.replace('- 输入参考图', '- 时长：10 秒\n- 输入参考图') }))
  const model = { ...f.model, video_config: { ...f.model.video_config, params: [{ name: 'duration_seconds', type: 'integer', min: 4, max: 15 }] } }
  await f.render({ textOptions, frameOptions: [image('cat')], models: [model] })
  await f.attach()
  await f.match()
  assert.equal(f.submit().disabled, false)
  assert.match(f.container.querySelector('.design-video-settings-trigger')!.textContent!, /10\s*秒/)
  await f.click(f.container.querySelector('.design-video-settings-trigger'))
  await f.click(f.container.querySelector('[aria-label="减少视频时长"]'))
  assert.equal(f.submit().disabled, true)
  assert.match(f.container.querySelector('[role="alert"]')!.textContent!, /脚本要求 10 秒，当前请求为 9 秒/)
})

function agnesModel(flash = false): any {
  const modes = ['text_to_video', 'image_to_video', 'last_frame_to_video', 'first_last_to_video', 'reference_image_to_video']
  const reference = (role: string, max_count: number) => ({ role, max_count, media_type: role === 'reference_audio' ? 'audio' : role === 'reference_video' ? 'video' : 'image', mime: [], max_bytes: 30 * 1024 * 1024 })
  return { id: flash ? 'flash' : 'agnes', model: `agnes-video-2.5${flash ? '-flash' : ''}@personal`, kind: 'video', ready: true, display_name: flash ? 'Agnes Flash' : 'Agnes 2.5', video_config: {
    modes,
    defaults: Object.fromEntries(modes.map(mode => [mode, { resolution: '720P', aspect_ratio: '21:9', duration_seconds: 6 }])),
    params: [
      { name: 'resolution', type: 'string', choices: flash ? ['720P'] : ['720P', '1080P', '1K', '2K'] },
      { name: 'aspect_ratio', type: 'string', choices: ['21:9', '16:9', '4:3', '1:1', '3:4', '9:16'] },
      { name: 'duration_seconds', type: 'integer', min: 4, max: 12 },
      { name: 'seed', type: 'integer', min: 0, max: 1000 },
    ],
    references: [reference('reference_image', flash ? 5 : 9), reference('reference_audio', 3), ...flash ? [] : [reference('reference_video', 3)]],
    reference_modes: [{ mode: 'reference_image_to_video', required_roles: [], optional_roles: ['reference_image', 'reference_audio', ...flash ? [] : ['reference_video']] }],
  } }
}

test('Agnes configuration stays compact, infers tail-frame mode and submits official defaults with the seed', async t => {
  const f = await setup(t)
  const model = agnesModel()
  const placeholder = { id: 'video', type: 'video', empty: true, x: 0, y: 0, width: 800, height: 450, zIndex: 0, parameters: { durationSeconds: 6 } }
  await f.render({ node: placeholder, models: [model], frameOptions: [image('end')] })
  assert.match(f.container.querySelector('.design-video-settings-trigger')!.textContent!, /16:9.*720P.*5\s*秒/)
  await f.click(f.container.querySelector('.design-video-settings-trigger'))
  assert.deepEqual([...f.container.querySelectorAll('[role="tab"]')].map(item => item.textContent), ['全能参考', '首尾帧'])
  assert.deepEqual([...f.container.querySelectorAll('.design-video-resolution-options button')].map(item => item.textContent), ['720P', '1080P', '1K', '2K'])
  const slider = f.container.querySelector<HTMLInputElement>('[aria-label="视频时长"]')!
  assert.equal(slider.min, '4'); assert.equal(slider.max, '12'); assert.equal(slider.value, '5')
  assert.equal(f.container.querySelector('.design-video-mode-config'), null, '不新增模式说明框和重复素材入口')
  assert.equal(f.container.querySelector('.design-video-settings-header'), null, '不重复展示模型标题')
  await f.click([...f.container.querySelectorAll('[role="tab"]')].find(item => item.textContent === '首尾帧'))
  await f.click(f.container.querySelector('.design-video-settings-trigger'))
  await f.click(f.container.querySelector('[aria-label="配置尾帧"]'))
  await f.click(document.querySelector('[role="option"][aria-label="end"]'))
  await f.click(f.container.querySelector('.design-video-settings-trigger'))
  const input = f.container.querySelector<HTMLInputElement>('[aria-label="随机种子"]')!
  const setInput = Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, 'value')!.set!
  const setText = Object.getOwnPropertyDescriptor(window.HTMLTextAreaElement.prototype, 'value')!.set!
  await React.act(async () => { setInput.call(input, '0'); input.dispatchEvent(new window.Event('input', { bubbles: true })); const textarea = f.container.querySelector('textarea')!; setText.call(textarea, '猫走向门口'); textarea.dispatchEvent(new window.Event('input', { bubbles: true })) })
  assert.equal(f.submit().disabled, false)
  await f.click(f.submit())
  assert.equal(f.submissions[0][1].seed, 0)
  assert.equal(f.submissions[0][1].durationSeconds, 5)
  assert.deepEqual(f.submissions[0][2], { mode: 'last_frame_to_video', references: [{ role: 'last_frame', sourcePath: image('end').sourcePath }] })
  await React.act(async () => { setInput.call(input, '1.5'); input.dispatchEvent(new window.Event('input', { bubbles: true })) })
  assert.match(f.container.querySelector('[role="alert"]')!.textContent!, /随机种子/)
})

test('Agnes reference configuration selects audio and video separately and Flash enforces its own image limit', async t => {
  const f = await setup(t)
  const model = agnesModel()
  const mediaOptions = [{ id: 'audio', title: '配音参考', role: 'reference_audio', sourcePath: 'assets/audio/voice.wav' }, { id: 'video', title: '动作参考', role: 'reference_video', sourcePath: 'assets/videos/motion.mp4' }]
  const frameOptions = Array.from({ length: 6 }, (_, index) => image(`image-${index}`))
  await f.render({ models: [model], frameOptions, mediaOptions })
  const open = () => f.click(f.container.querySelector('.design-video-settings-trigger'))
  await open()
  await f.click([...f.container.querySelectorAll('[role="tab"]')].find(item => item.textContent === '全能参考'))
  assert.match(f.container.querySelector('[aria-label="参考素材数量"]')!.textContent!, /音频 0\/3.*视频 0\/3/)
  for (const title of ['配音参考', '动作参考']) {
    await f.click(f.container.querySelector('[aria-label="添加参考素材"]'))
    await f.click(document.querySelector(`[role="option"][aria-label="${title}"]`))
  }
  const textarea = f.container.querySelector('textarea')!
  await React.act(async () => { Object.getOwnPropertyDescriptor(window.HTMLTextAreaElement.prototype, 'value')!.set!.call(textarea, '参考动作和声音'); textarea.dispatchEvent(new window.Event('input', { bubbles: true })) })
  assert.equal(f.submit().disabled, false, '目录允许音视频参考时不能强制要求图片')
  await f.click(f.submit())
  assert.deepEqual(f.submissions[0][2].references, mediaOptions.map(option => ({ role: option.role, sourcePath: option.sourcePath })))
  await f.render({ models: [model, agnesModel(true)], frameOptions, mediaOptions })
  await f.click(f.container.querySelector('.design-video-model'))
  await f.click([...f.container.querySelectorAll('.design-video-model-options button')].find(item => item.textContent === 'Agnes Flash'))
  await open()
  await f.click([...f.container.querySelectorAll('[role="tab"]')].find(item => item.textContent === '全能参考'))
  assert.deepEqual([...f.container.querySelectorAll('.design-video-resolution-options button')].map(item => item.textContent), ['720P'])
  for (let index = 0; index < 5; index++) {
    await f.click(f.container.querySelector('[aria-label="添加参考素材"]'))
    assert.equal(document.querySelector('[role="group"][aria-label="参考视频"]'), null, 'Flash 不提供视频参考入口')
    await f.click(document.querySelector(`[role="option"][aria-label="image-${index}"]`))
  }
  await f.click(f.container.querySelector('[aria-label="添加参考素材"]'))
  assert.equal(document.querySelector<HTMLButtonElement>('[role="option"][aria-label="image-5"]')!.disabled, true)
  assert.equal(document.querySelector<HTMLButtonElement>('[role="option"][aria-label="配音参考"]')!.disabled, false, '图片满额不影响音频参考')
  for (const locale of ['ja-JP', 'ar']) {
    await React.act(async () => { await f.i18n.changeLanguage(locale) })
    const header = document.querySelector('.design-video-material-header span')!.textContent!
    const listLabel = document.querySelector('[role="listbox"]')!.getAttribute('aria-label')
    assert.ok(header.includes(f.i18n.t('canvasItem.audio')))
    assert.ok(!header.includes(f.i18n.t('canvasResults.video')))
    assert.equal(f.container.querySelector('.design-video-add')!.getAttribute('title'), listLabel)
    assert.ok(listLabel?.includes(f.i18n.t('canvasResults.image')))
    assert.ok(!listLabel?.includes(f.i18n.t('canvasResults.video')))
  }
})

test('switching from H3 to Agnes does not inherit H3 parameters and mode limits remain catalog-driven', async t => {
  const f = await setup(t)
  const agnes = agnesModel()
  agnes.video_config.limits = { reference_image_to_video: { duration_seconds: { min: 4, max: 8, step: 2 } } }
  const h3 = { ...agnesModel(), id: 'h3', model: 'MiniMax-H3', display_name: 'H3' }
  const node = { id: 'video', type: 'video', empty: true, x: 0, y: 0, width: 800, height: 450, zIndex: 0, parameters: { model: 'h3', durationSeconds: 12, resolution: '2K', aspectRatio: '9:16' } }
  await f.render({ node, models: [h3, agnes] })
  await f.click(f.container.querySelector('.design-video-model'))
  await f.click([...f.container.querySelectorAll('.design-video-model-options button')].find(item => item.textContent === 'Agnes 2.5'))
  assert.match(f.container.querySelector('.design-video-settings-trigger')!.textContent!, /16:9.*720P.*5\s*秒/)
  await f.click(f.container.querySelector('.design-video-settings-trigger'))
  await f.click([...f.container.querySelectorAll('[role="tab"]')].find(item => item.textContent === '全能参考'))
  assert.equal(f.container.querySelector<HTMLInputElement>('[aria-label="视频时长"]')!.max, '8')
  assert.equal(f.container.querySelector<HTMLInputElement>('[aria-label="视频时长"]')!.step, '2')
})

test('切换日语和阿语时保留模型、比例、时长、零种子和用户输入', async t => {
  const f = await setup(t)
  await f.render({ models: [agnesModel(false)] })
  await f.click(f.container.querySelector('.design-video-settings-trigger'))
  const control = (selector: string) => f.container.querySelector<HTMLInputElement>(selector)!
  const change = async (input: HTMLInputElement | HTMLTextAreaElement, value: string) => React.act(async () => {
    const prototype = input.tagName === 'TEXTAREA' ? window.HTMLTextAreaElement.prototype : window.HTMLInputElement.prototype
    Object.getOwnPropertyDescriptor(prototype, 'value')!.set!.call(input, value)
    input.dispatchEvent(new window.Event('input', { bubbles: true }))
  })
  await f.click([...f.container.querySelectorAll('button')].find(b => b.textContent === '9:16'))
  await change(control('.design-video-duration-range'), '8')
  await change(control('.design-video-seed input'), '0')
  await change(f.container.querySelector('textarea')!, '窓辺の光 · ضوء الصباح')
  for (const [lang, heading] of [['ja-JP', '動画生成の設定'], ['ar', 'إعدادات توليد الفيديو']]) {
    await React.act(async () => { await f.i18n.changeLanguage(lang) })
    assert.equal(f.container.querySelector('.design-video-settings')?.getAttribute('aria-label'), heading)
    assert.equal(control('.design-video-duration-range').value, '8')
    assert.equal(control('.design-video-seed input').value, '0')
    assert.equal(f.container.querySelector('.design-video-ratio-grid [aria-pressed="true"]')?.textContent, '9:16')
    assert.equal(f.submit().getAttribute('aria-label'), f.i18n.t('videoEdit.generation.generate'))
  }
  await f.click(f.submit())
  assert.deepEqual(f.submissions, [['窓辺の光 · ضوء الصباح', { model: 'agnes', aspectRatio: '9:16', resolution: '720P', durationSeconds: 8, seed: 0 }, { mode: 'text_to_video', references: [] }]])
})

test('resolution-dependent duration limits update immediately and existing Agnes parameters remain intact', async t => {
  const f = await setup(t)
  const model = agnesModel()
  model.video_config.param_rules = [{ when: { param_equals: { resolution: '2K' } }, name: 'duration_seconds', max: 6 }]
  const node = { id: 'video', type: 'video', empty: false, x: 0, y: 0, width: 800, height: 450, zIndex: 0, parameters: { model: 'agnes', durationSeconds: 12, resolution: '720P', aspectRatio: '9:16', seed: 17 } }
  await f.render({ node, models: [model] })
  assert.match(f.container.querySelector('.design-video-settings-trigger')!.textContent!, /9:16.*12\s*秒/)
  await f.click(f.container.querySelector('.design-video-settings-trigger'))
  assert.equal(f.container.querySelector<HTMLInputElement>('[aria-label="随机种子"]')!.value, '17')
  await f.click([...f.container.querySelectorAll('.design-video-resolution-options button')].find(item => item.textContent === '2K'))
  assert.equal(f.container.querySelector<HTMLInputElement>('[aria-label="视频时长"]')!.max, '6')
  assert.equal(f.container.querySelector<HTMLInputElement>('[aria-label="视频时长"]')!.value, '6')
  await f.render({ node, models: [{ ...model, video_config: { ...model.video_config, params: model.video_config.params.filter((item: any) => item.name !== 'seed') } }] })
  assert.equal(f.container.querySelector('[aria-label="随机种子"]'), null, '目录未声明的扩展参数不冒充可用')
})

test('video reference options are per asset, preserve zero/false and reset when removed', async t => {
  const f = await setup(t)
  const mediaOptions = ['动作参考', '节奏参考'].map((title, index) => ({ id: `video-${index}`, title, role: 'reference_video', sourcePath: `assets/videos/${index}.mp4` }))
  await f.render({ models: [agnesModel()], mediaOptions })
  await f.click(f.container.querySelector('.design-video-settings-trigger'))
  await f.click([...f.container.querySelectorAll('[role="tab"]')].find(item => item.textContent === '全能参考'))
  for (const option of mediaOptions) {
    await f.click(f.container.querySelector('[aria-label="添加参考素材"]'))
    await f.click(document.querySelector(`[role="option"][aria-label="${option.title}"]`))
  }
  assert.equal(document.querySelector('.design-video-reference-settings'), null, '未点已选素材时不增加配置面板')
  const inputValue = Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, 'value')!.set!
  const setStart = async (title: string, value: string) => React.act(async () => { const input = document.querySelector<HTMLInputElement>(`[aria-label="参考起点 ${title}"]`)!; inputValue.call(input, value); input.dispatchEvent(new window.Event('input', { bubbles: true })) })
  const setAudio = async (title: string, label: string) => {
    await f.click(document.querySelector(`[aria-label="参考声音 ${title}"]`))
    const option = [...document.querySelectorAll('[role="option"]')].find(option => option.textContent === label)!
    // Base UI 只接受已高亮的虚拟点击或完整指针点击，不把单独的 .click() 当作选择。
    await React.act(async () => {
      option.dispatchEvent(new window.MouseEvent('pointerdown', { bubbles: true, button: 0, buttons: 1 }))
      option.dispatchEvent(new window.MouseEvent('pointerup', { bubbles: true, button: 0 }))
      option.dispatchEvent(new window.MouseEvent('click', { bubbles: true, button: 0, detail: 1 }))
    })
    assert.equal(document.querySelector(`[aria-label="参考声音 ${title}"]`)!.textContent, label)
  }
  const describe = async () => React.act(async () => { const textarea = f.container.querySelector('textarea')!; Object.getOwnPropertyDescriptor(window.HTMLTextAreaElement.prototype, 'value')!.set!.call(textarea, '参考动作和节奏'); textarea.dispatchEvent(new window.Event('input', { bubbles: true })) })
  await f.click(f.container.querySelector('[aria-label="配置参考视频 动作参考"]'))
  await setStart('动作参考', '35')
  await setAudio('动作参考', '不使用')
  await f.click(f.container.querySelector('[aria-label="配置参考视频 节奏参考"]'))
  await setStart('节奏参考', '0')
  await setAudio('节奏参考', '使用')
  await describe()
  await f.click(f.submit())
  assert.deepEqual(f.submissions[0][2].references, [
    { role: 'reference_video', sourcePath: 'assets/videos/0.mp4', startSeconds: 35, requireAudio: false },
    { role: 'reference_video', sourcePath: 'assets/videos/1.mp4', startSeconds: 0, requireAudio: true },
  ])
  await f.click(f.container.querySelector('[aria-label="配置参考视频 动作参考"]'))
  await setStart('动作参考', '-1')
  await describe()
  assert.equal(f.submit().disabled, true)
  assert.match(f.container.querySelector('[role="alert"]')!.textContent!, /起点必须为非负秒数/)
  await React.act(async () => f.container.querySelector('form')!.dispatchEvent(new window.Event('submit', { bubbles: true, cancelable: true })))
  assert.equal(f.submissions.length, 1, '非法起点不能绕过按钮禁用')
  await setStart('动作参考', '')
  await setAudio('动作参考', '默认')
  await f.click(f.container.querySelector('[aria-label="移除参考视频 节奏参考"]'))
  await f.click(f.container.querySelector('[aria-label="添加参考素材"]'))
  await f.click(document.querySelector('[role="option"][aria-label="节奏参考"]'))
  await f.click(f.submit())
  assert.deepEqual(f.submissions[1][2].references, mediaOptions.map(option => ({ role: option.role, sourcePath: option.sourcePath })), '默认值不强行发送，重新添加素材不残留旧选项')
  await f.click(f.container.querySelector('[aria-label="配置参考视频 动作参考"]'))
  await setStart('动作参考', '2.5')
  await setAudio('动作参考', '不使用')
  const agnes = agnesModel()
  const h3 = { ...agnesModel(), id: 'h3', model: 'MiniMax-H3', display_name: 'H3' }
  await f.render({ models: [agnes, h3], mediaOptions })
  await f.click(f.container.querySelector('.design-video-model'))
  await f.click([...f.container.querySelectorAll('.design-video-model-options button')].find(button => button.textContent === 'H3'))
  assert.equal(f.container.querySelector('[aria-label="配置参考视频 动作参考"]'), null, '不把 Agnes 专属参数强加给 H3')
  await describe()
  await f.click(f.submit())
  assert.deepEqual(f.submissions.at(-1)[2].references, mediaOptions.map(option => ({ role: option.role, sourcePath: option.sourcePath })), '换模型不泄漏 Agnes 视频参考选项')
})
