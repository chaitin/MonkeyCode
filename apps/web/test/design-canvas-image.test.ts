import { test } from 'node:test'
import assert from 'node:assert/strict'
import { createRequire } from 'node:module'
import * as React from 'react'
import { createMarkdownDom } from './helpers/markdown-dom.ts'
import { createSourceLoader } from './helpers/load-source.ts'

test('image prompt composer opens generation settings and submits selected options', async (t) => {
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
  await React.act(async () => root.render(React.createElement(ImagePromptComposer, { node, models: settings.config.models.all, onAspectRatioChange: (value: string) => ratios.push(value), onSubmit: async (prompt: string, parameters: unknown) => submissions.push({ prompt, parameters }) })))

  const form = container.querySelector('.design-image-composer') as HTMLFormElement
  const textarea = container.querySelector('[aria-label="图片生成描述"]') as HTMLTextAreaElement
  assert.ok(form)
  assert.equal(textarea.maxLength, 20000)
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
  await React.act(async () => (container.querySelector('[aria-label="开始重新生成图片"]') as HTMLButtonElement).click())
  assert.deepEqual(submissions, [{ prompt: '给花朵添加手绘花边', parameters: { aspectRatio: '16:9', quality: '2K' } }])
})
