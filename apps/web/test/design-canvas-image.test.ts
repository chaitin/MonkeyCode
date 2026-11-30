/**
 * [INPUT]: 依赖图片输入框、模型配置和 DOM。
 * [OUTPUT]: 验证参数选择、提交、尺寸与图片能力禁用后草稿保留。
 * [POS]: 图片生成交互回归；不调用实际模型。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
import { before, test } from 'node:test'
import assert from 'node:assert/strict'
import { createRequire } from 'node:module'
import * as React from 'react'
import { createMarkdownDom } from './helpers/markdown-dom.ts'
import { createSourceLoader, initTestI18n } from './helpers/load-source.ts'

before(async () => { await initTestI18n('zh-CN') })

test('image prompt composer opens generation settings and submits selected options', async (t) => {
  const i18n = await initTestI18n('zh-CN', 'ar')
  t.after(async () => { await i18n.changeLanguage('zh-CN') })
  const dom = createMarkdownDom()
  const { createRoot } = createRequire(import.meta.url)('react-dom/client')
  const submissions: any[] = []
  const ratios: string[] = []
  const settings = { config: { models: { all: [{
    id: 'image-model', model: 'grok-imagine-image-2.0', display_name: 'Grok Imagine Image 2.0', kind: 'image', ready: true,
    image_config: { qualities: ['1K', '2K', '4K'], aspect_ratios: ['1:1', '4:3', '3:4', '16:9', '9:16', '3:2', '2:3', '21:9'], default_quality: '1K', default_aspect_ratio: '1:1', operations: ['generate', 'edit'], max_images: 4, max_reference_images: 5, supports_reference_image: true },
  }] } }, load: async () => {} }
  const useSettings = (selector: (state: any) => unknown) => React.useSyncExternalStore(() => () => {}, () => selector(settings), () => selector(settings))
  const loader = createSourceLoader({
    '@/services/design': {},
    '@/features/settings/store': { useSettings },
    '@hugeicons/react': { HugeiconsIcon: ({ icon: _icon, ...props }: any) => React.createElement('svg', props) },
    '@hugeicons/core-free-icons': { Maximize01Icon: {}, Minimize01Icon: {} },
    '@monkeyai/ui/components/button': { Button: ({ children, ...props }: any) => React.createElement('button', props, children) },
  })
  const { ImagePromptComposer, imageAspectRatios } = loader.load(loader.source('features/design-canvas/ImageTools.tsx'))
  assert.deepEqual(imageAspectRatios({ ...settings.config.models.all[0].image_config, allowed_aspect_ratios: { '2K': ['1:1', '16:9'] } }, '2K'), ['1:1', '16:9'])
  const node = { id: 'image-1', type: 'image', title: '花朵', source: 'assets/images/flower.png', x: 0, y: 0, width: 600, height: 600, zIndex: 0 }
  const container = document.createElement('div')
  document.body.append(container)
  const root = createRoot(container)
  t.after(async () => { await React.act(async () => root.unmount()); container.remove(); dom.close() })
  let canvasWheels = 0
  await React.act(async () => root.render(React.createElement('div', { onWheel: (event: React.WheelEvent) => { canvasWheels++; event.preventDefault() } },
    React.createElement(ImagePromptComposer, { sessionId: 's', node, models: settings.config.models.all, onAspectRatioChange: (value: string) => ratios.push(value), onSubmit: async (prompt: string, parameters: unknown) => submissions.push({ prompt, parameters }) }),
  )))

  const form = container.querySelector('.design-image-composer') as HTMLFormElement
  const textarea = container.querySelector('[aria-label="图片生成描述"]') as HTMLTextAreaElement
  assert.ok(form)
  assert.ok(form.matches('.conversation-composer[data-canvas-layout] > .composer-frame'), '图片输入框复用对话输入框的画布外观')
  assert.ok(form.querySelector('.design-image-add.composer-attachment svg'), '添加按钮使用共享图标而不是文字加号')
  assert.ok(form.querySelector('button[type="submit"].composer-send svg'), '发送按钮复用对话输入框样式与图标')
  for (const target of [textarea, form.querySelector('.design-image-composer-controls')!]) {
    for (const modifiers of [{}, { ctrlKey: true }, { metaKey: true }]) {
      const wheel = new window.WheelEvent('wheel', { bubbles: true, cancelable: true, deltaX: 20, deltaY: 100, ...modifiers })
      await React.act(async () => { target.dispatchEvent(wheel) })
      assert.equal(canvasWheels, 0, '输入面板内的滚轮不能触发画布平移或缩放')
      assert.equal(wheel.defaultPrevented, false, '保留输入框及面板的原生滚动')
    }
  }
  assert.equal(textarea.maxLength, 20000)
  assert.equal(textarea.rows, 3, '默认输入区紧凑，长描述仍可滚动和展开')
  assert.equal(container.querySelector('[role="dialog"]'), null)
  assert.match(container.querySelector('.design-image-settings-trigger')?.textContent ?? '', /1:1.*1k/)
  assert.equal(container.querySelector('.design-image-model')?.textContent, 'Grok Imagine Image 2.0')
  assert.equal(form.textContent?.includes('× 1'), false)

  await React.act(async () => (container.querySelector('.design-image-settings-trigger') as HTMLButtonElement).click())
  assert.ok(container.querySelector('[role="dialog"][aria-label="图片生成设置"]'))
  assert.equal(container.querySelectorAll('.design-image-ratio-grid button').length, 8)
  await React.act(async () => ([...container.querySelectorAll<HTMLButtonElement>('.design-image-ratio-grid button')].find(button => button.textContent === '16:9')!).click())
  await React.act(async () => ([...container.querySelectorAll<HTMLButtonElement>('.design-image-quality-options button')].find(button => button.textContent === '2k')!).click())
  assert.equal(container.querySelector('[aria-label="图片画质"]'), null)
  assert.equal(container.querySelector('.design-image-background-options'), null)
  assert.deepEqual(ratios, ['16:9'])

  const setter = Object.getOwnPropertyDescriptor(window.HTMLTextAreaElement.prototype, 'value')?.set
  await React.act(async () => { setter?.call(textarea, '给花朵添加手绘花边'); textarea.dispatchEvent(new window.Event('input', { bubbles: true })) })
  await React.act(async () => (container.querySelector('[aria-label="展开输入框"]') as HTMLButtonElement).click())
  assert.equal(form.classList.contains('is-expanded'), true)
  assert.equal(textarea.value, '给花朵添加手绘花边')
  await React.act(async () => (container.querySelector('[aria-label="收起输入框"]') as HTMLButtonElement).click())
  assert.equal(form.classList.contains('is-expanded'), false)
  assert.equal(textarea.value, '给花朵添加手绘花边')
  textarea.focus()
  await React.act(async () => { await i18n.changeLanguage('ar') })
  assert.equal(document.activeElement, textarea)
  assert.equal(textarea.placeholder, 'صِف التعديلات التي تريد إجراءها على هذه الصورة…')
  assert.deepEqual(ratios, ['16:9'])
  await React.act(async () => container.querySelector<HTMLButtonElement>('button[aria-label="إعادة إنشاء الصورة"]')!.click())
  assert.deepEqual(submissions, [{ prompt: '给花朵添加手绘花边', parameters: { aspectRatio: '16:9', quality: '2K', model: 'image-model' } }])
})

test('image prompt composer follows container dimensions instead of the model default', async (t) => {
  const dom = createMarkdownDom()
  const { createRoot } = createRequire(import.meta.url)('react-dom/client')
  const loader = createSourceLoader({
    '@/services/design': {},
    '@hugeicons/react': { HugeiconsIcon: ({ icon: _icon, ...props }: any) => React.createElement('svg', props) },
    '@hugeicons/core-free-icons': { Maximize01Icon: {}, Minimize01Icon: {} },
    '@monkeyai/ui/components/button': { Button: ({ children, ...props }: any) => React.createElement('button', props, children) },
  })
  const { ImagePromptComposer } = loader.load(loader.source('features/design-canvas/ImageTools.tsx'))
  const model = {
    id: 'image-model', display_name: 'Image model', kind: 'image', ready: true,
    image_config: { qualities: ['1K', '2K'], aspect_ratios: ['1:1', '4:3', '3:4', '16:9', '9:16'], default_quality: '1K', default_aspect_ratio: '1:1', allowed_aspect_ratios: { '2K': ['1:1', '16:9'] } },
  }
  let node = { id: 'portrait', type: 'image', source: 'poster.png', x: 0, y: 0, width: 768, height: 1024, zIndex: 0 }
  const changes: string[] = []
  const submissions: any[] = []
  const container = document.createElement('div')
  document.body.append(container)
  const root = createRoot(container)
  t.after(async () => { await React.act(async () => root.unmount()); container.remove(); dom.close() })
  const render = async (models: any[] = [model]) => React.act(async () => root.render(React.createElement(ImagePromptComposer, {
    sessionId: 's', node, models, onAspectRatioChange: (value: string) => changes.push(value),
    onSubmit: (prompt: string, parameters: unknown) => submissions.push({ prompt, parameters }),
  })))
  const summary = () => container.querySelector('.design-image-settings-trigger')?.textContent ?? ''
  const chooseRatio = async (value: string) => React.act(async () => ([...container.querySelectorAll<HTMLButtonElement>('.design-image-ratio-grid button')].find(button => button.textContent === value)!).click())

  await render([])
  assert.equal(container.querySelector('.design-image-model'), null, '目录里没有图片模型时不摆模型入口，也不写「默认图片模型」')
  assert.equal(container.querySelector('.design-image-divider'), null, '模型入口不显示时分隔线一并收起')
  assert.ok(container.querySelector('.design-image-settings-trigger'), '比例与清晰度入口照常显示')
  await render()
  assert.match(summary(), /3:4/)
  assert.doesNotMatch(summary(), /≈/)
  assert.deepEqual(changes, [], 'reading a portrait container must not resize it to the default')
  await React.act(async () => (container.querySelector('.design-image-settings-trigger') as HTMLButtonElement).click())
  assert.equal(container.querySelector('.design-image-ratio-grid button[aria-pressed="true"]')?.textContent, '3:4')
  const textarea = container.querySelector('textarea') as HTMLTextAreaElement
  const setter = Object.getOwnPropertyDescriptor(window.HTMLTextAreaElement.prototype, 'value')?.set
  await React.act(async () => { setter?.call(textarea, '保持竖版构图'); textarea.dispatchEvent(new window.Event('input', { bubbles: true })) })
  await React.act(async () => (container.querySelector('[aria-label="开始重新生成图片"]') as HTMLButtonElement).click())
  assert.deepEqual(submissions, [{ prompt: '保持竖版构图', parameters: { aspectRatio: '3:4', quality: '1K', model: 'image-model' } }])

  await chooseRatio('1:1')
  assert.deepEqual(changes, ['1:1'])
  node = { ...node, width: 900, height: 900 }
  await render()
  assert.match(summary(), /1:1/)
  node = { ...node, width: 1600, height: 900 }
  await render()
  assert.match(summary(), /16:9/, 'external resize must replace the previous local selection')
  node = { ...node, width: 751, height: 1000 }
  await render()
  assert.match(summary(), /3:4/)
  assert.doesNotMatch(summary(), /≈/, 'pixel rounding must not mark a standard ratio as custom')
  node = { ...node, width: 700, height: 1000 }
  await render()
  assert.match(summary(), /≈.*3:4/, 'nonstandard dimensions must not claim an exact preset')
  assert.match(container.querySelector('.design-image-settings-trigger')?.getAttribute('title') ?? '', /700 × 1,000/)

  await React.act(async () => ([...container.querySelectorAll<HTMLButtonElement>('.design-image-quality-options button')].find(button => button.textContent === '2k')!).click())
  assert.equal(changes.at(-1), '1:1', 'quality changes must still choose a supported ratio')
  node = { ...node, id: 'landscape', width: 1600, height: 900 }
  await render()
  assert.match(summary(), /16:9/, 'switching nodes must not reuse another container’s ratio')
})

test('image prompt composer switches image model and resubmits with it', async (t) => {
  const dom = createMarkdownDom()
  const { createRoot } = createRequire(import.meta.url)('react-dom/client')
  const loader = createSourceLoader({
    '@/services/design': {},
    '@hugeicons/react': { HugeiconsIcon: ({ icon: _icon, ...props }: any) => React.createElement('svg', props) },
    '@hugeicons/core-free-icons': { Maximize01Icon: {}, Minimize01Icon: {} },
    '@monkeyai/ui/components/button': { Button: ({ children, ...props }: any) => React.createElement('button', props, children) },
  })
  const { ImagePromptComposer } = loader.load(loader.source('features/design-canvas/ImageTools.tsx'))
  const models = [
    { id: 'model-a', display_name: 'Model A', kind: 'image', ready: true, image_config: { qualities: ['1K'], aspect_ratios: ['1:1'], default_quality: '1K', default_aspect_ratio: '1:1' } },
    { id: 'model-b', display_name: 'Model B', kind: 'image', ready: true, image_config: { qualities: ['2K'], aspect_ratios: ['16:9'], default_quality: '2K', default_aspect_ratio: '16:9' } },
  ]
  const node = { id: 'image-1', type: 'image', source: 'a.png', x: 0, y: 0, width: 1024, height: 1024, zIndex: 0 }
  const submissions: any[] = []
  const container = document.createElement('div')
  document.body.append(container)
  const root = createRoot(container)
  t.after(async () => { await React.act(async () => root.unmount()); container.remove(); dom.close() })
  await React.act(async () => root.render(React.createElement(ImagePromptComposer, { sessionId: 's', node, models, onSubmit: (prompt: string, parameters: unknown) => submissions.push({ prompt, parameters }) })))

  // 目录里不止一个生图模型时才能切换；只有一个时保持原来的静态文案
  const trigger = container.querySelector('.design-image-model') as HTMLButtonElement
  assert.equal(trigger.tagName, 'BUTTON')
  assert.equal(trigger.textContent, 'Model A')
  await React.act(async () => trigger.click())
  const options = [...container.querySelectorAll<HTMLButtonElement>('.design-image-model-options button')]
  assert.deepEqual(options.map(option => option.textContent), ['Model A', 'Model B'])
  assert.equal(options[0].querySelector('svg') !== null, true, '当前模型这一行带对勾')
  assert.equal(options[1].querySelector('svg'), null)
  assert.match(trigger.title, /图片模型：Model A/, '入口悬浮提示说明这是图片模型入口和当前值')
  await React.act(async () => options[1].click())
  assert.equal(container.querySelector('.design-image-model')?.textContent, 'Model B')
  // 换模型后比例与清晰度都按新模型的可选项重算，提交时带上新模型
  assert.match(container.querySelector('.design-image-settings-trigger')?.textContent ?? '', /16:9.*2k/)
  const textarea = container.querySelector('textarea') as HTMLTextAreaElement
  const setter = Object.getOwnPropertyDescriptor(window.HTMLTextAreaElement.prototype, 'value')?.set
  await React.act(async () => { setter?.call(textarea, '换成横版'); textarea.dispatchEvent(new window.Event('input', { bubbles: true })) })
  await React.act(async () => (container.querySelector('[aria-label="开始重新生成图片"]') as HTMLButtonElement).click())
  assert.deepEqual(submissions, [{ prompt: '换成横版', parameters: { aspectRatio: '16:9', quality: '2K', model: 'model-b' } }])
})

test('canvas image model survives node switches and composer remounts without leaking to other canvases', async (t) => {
  const dom = createMarkdownDom()
  const { createRoot } = createRequire(import.meta.url)('react-dom/client')
  const loader = createSourceLoader({
    '@/services/design': {},
    '@hugeicons/react': { HugeiconsIcon: ({ icon: _icon, ...props }: any) => React.createElement('svg', props) },
    '@hugeicons/core-free-icons': {},
    '@monkeyai/ui/components/button': { Button: ({ children, ...props }: any) => React.createElement('button', props, children) },
  })
  const { ImagePromptComposer } = loader.load(loader.source('features/design-canvas/ImageTools.tsx'))
  const { useDesignCanvas } = loader.load(loader.source('entities/design-canvas/store.ts'))
  const models = [
    { id: 'agnes', display_name: 'Agnes', kind: 'image', ready: true, image_config: { qualities: ['1K'], aspect_ratios: ['1:1'], default_quality: '1K' } },
    { id: 'gpt', display_name: 'GPT', kind: 'image', ready: true, image_config: { qualities: ['2K'], aspect_ratios: ['1:1', '16:9'], default_quality: '2K' } },
  ]
  const node = { id: 'image-1', type: 'image', source: 'a.png', x: 0, y: 0, width: 1024, height: 1024, zIndex: 0 }
  const submissions: any[] = []
  const container = document.createElement('div')
  document.body.append(container)
  const root = createRoot(container)
  t.after(async () => { await React.act(async () => root.unmount()); container.remove(); dom.close() })
  const render = async (sessionId = 'canvas-a', nodeId = node.id, available = models) => React.act(async () => root.render(React.createElement(ImagePromptComposer, {
    key: sessionId + ':' + nodeId, sessionId, node: { ...node, id: nodeId }, models: available,
    onSubmit: async (prompt: string, parameters: unknown) => submissions.push({ prompt, parameters }),
  })))
  const modelName = () => container.querySelector('.design-image-model')?.textContent
  const chooseModel = async (name: string) => {
    await React.act(async () => (container.querySelector('.design-image-model') as HTMLButtonElement).click())
    await React.act(async () => ([...container.querySelectorAll<HTMLButtonElement>('.design-image-model-options button')].find(button => button.textContent === name)!).click())
  }
  const submit = async () => {
    const textarea = container.querySelector('textarea') as HTMLTextAreaElement
    const setter = Object.getOwnPropertyDescriptor(window.HTMLTextAreaElement.prototype, 'value')!.set!
    await React.act(async () => { setter.call(textarea, '保留主体'); textarea.dispatchEvent(new window.Event('input', { bubbles: true })) })
    await React.act(async () => (container.querySelector('[type="submit"]') as HTMLButtonElement).click())
  }

  await render()
  assert.equal(modelName(), 'Agnes')
  await chooseModel('GPT')
  assert.equal(modelName(), 'GPT')
  await render('canvas-a', 'image-2')
  assert.equal(modelName(), 'GPT', '同一画布的另一个图片容器沿用最近选择')
  await render()
  assert.equal(modelName(), 'GPT', '切回原容器不应回退到目录第一项')
  await React.act(async () => root.render(null))
  await render()
  assert.equal(modelName(), 'GPT', '点击空白处关闭输入框后重开仍保留选择')
  await submit()
  assert.deepEqual(submissions, [{ prompt: '保留主体', parameters: { aspectRatio: '1:1', quality: '2K', model: 'gpt' } }])

  await render('canvas-b')
  assert.equal(modelName(), 'Agnes', '另一个画布不继承当前画布的选择')
  await render()
  assert.equal(modelName(), 'GPT', '切换画布回来后仍保留 GPT')
  await render('canvas-a', node.id, [...models].reverse())
  assert.equal(modelName(), 'GPT', '目录刷新和重排不改变显式选择')
  await render('canvas-a', node.id, [])
  assert.equal(modelName(), undefined)
  await render()
  assert.equal(modelName(), 'GPT', '目录短暂未就绪不清除已选模型')

  await render('canvas-a', node.id, [models[0]!])
  assert.equal(modelName(), '选择图片模型', '所选模型下线不能假显示为 Agnes')
  assert.equal((container.querySelector('[type="submit"]') as HTMLButtonElement).disabled, true)
  await submit()
  assert.equal(submissions.length, 1, '所选模型不可用时不能静默改用另一模型生成')
  await render('canvas-a', node.id, [models[0]!, { ...models[1]!, ready: false }])
  assert.equal(modelName(), '选择图片模型')
  await render()
  assert.equal(modelName(), 'GPT', '所选模型恢复就绪后恢复原选择')
  await render('canvas-a', node.id, [models[0]!])
  await chooseModel('Agnes')
  await submit()
  assert.equal(submissions.at(-1)?.parameters.model, 'agnes', '模型下线后可显式选择另一个可用模型')
  await React.act(async () => useDesignCanvas.getState().reset())
  assert.deepEqual(useDesignCanvas.getState().imageGenerationModels, {}, '账号重置应清理所有画布的模型选择')
  await render()
  assert.equal(modelName(), 'Agnes')
})

test('unavailable image processing disables submission while retaining prompt and model settings', async t => {
  const dom = createMarkdownDom()
  const { createRoot } = createRequire(import.meta.url)('react-dom/client')
  const loader = createSourceLoader({
    '@/services/design': {},
    '@hugeicons/react': { HugeiconsIcon: () => React.createElement('svg') },
    '@hugeicons/core-free-icons': {},
    '@monkeyai/ui/components/button': { Button: ({ children, ...props }: any) => React.createElement('button', props, children) },
  })
  const { ImagePromptComposer } = loader.load(loader.source('features/design-canvas/ImageTools.tsx'))
  const container = document.createElement('div'); document.body.append(container)
  const root = createRoot(container)
  t.after(async () => { await React.act(() => root.unmount()); container.remove(); dom.close() })
  const models = [{ id: 'image', kind: 'image', ready: true, display_name: 'Image', image_config: { qualities: ['1K'], aspect_ratios: ['1:1'], operations: ['generate'] } }]
  const submissions: string[] = []
  const render = (unavailable: boolean) => React.act(async () => root.render(React.createElement(ImagePromptComposer, { sessionId: 'unavailable', node: { id: 'image', type: 'image', empty: true, width: 100, height: 100 }, models, unavailable, onSubmit: async (prompt: string) => { submissions.push(prompt) } })))
  await render(true)
  const textarea = container.querySelector('textarea')!
  await React.act(async () => {
    Object.getOwnPropertyDescriptor(window.HTMLTextAreaElement.prototype, 'value')!.set!.call(textarea, '保留这份描述')
    textarea.dispatchEvent(new window.Event('input', { bubbles: true }))
    container.querySelector('form')!.dispatchEvent(new window.Event('submit', { bubbles: true, cancelable: true }))
  })
  assert.equal(container.querySelector<HTMLButtonElement>('button[type="submit"]')!.disabled, true)
  assert.deepEqual(submissions, [])
  await render(false)
  assert.equal(textarea.value, '保留这份描述')
  assert.equal(container.querySelector<HTMLButtonElement>('button[type="submit"]')!.disabled, false)
  await React.act(async () => container.querySelector('form')!.dispatchEvent(new window.Event('submit', { bubbles: true, cancelable: true })))
  assert.deepEqual(submissions, ['保留这份描述'])
})
