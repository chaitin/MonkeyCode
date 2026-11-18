/**
 * [INPUT]: 真实图片组、图片组件、隔离 DOM 与工作区限时地址替身。
 * [OUTPUT]: 验证单图不变、多图切换、键盘、追加与移除、生成中和读取失败，以及来源隔离。
 * [POS]: 多图画廊行为回归，不调用生图模型、不改旧图片测试。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import * as React from 'react'
import type { ToolCallView } from '../src/entities/tool-call/types.ts'
import { createSourceLoader, fakeTranslation } from './helpers/load-source.ts'
import { createMarkdownDom } from './helpers/markdown-dom.ts'

const call = (id: string, status: ToolCallView['status'] = 'completed'): ToolCallView => ({
  id, name: 'media_generate_image', status, title: '生成图片',
  input: { prompt: '示例图片 ' + id, parameters: { aspect_ratio: '9:16' } },
  ...(status === 'completed' ? { output: JSON.stringify({ source_path: '.monkeyai/media/generated/' + id + '.png', width: 900, height: 1600 }) } : {}),
})

async function fixture(t: { after(fn: () => Promise<void> | void): void }) {
  const dom = createMarkdownDom()
  const { createRoot } = await import('react-dom/client')
  let responder = async (params: { sessionId: string; path: string }) => ({ url: 'http://localhost/' + params.sessionId + '/' + params.path.split('/').at(-1) })
  const loader = createSourceLoader({
    '@hugeicons/react': { HugeiconsIcon: () => null },
    '@hugeicons/core-free-icons': {},
    'react-i18next': fakeTranslation(),
    '@/services/acp': { connect: async () => ({ request: (_method: string, params: { sessionId: string; path: string }) => responder(params) }) },
    '@/services/acp/files': { clientFiles: { isRemote: () => false } },
    '@/entities/tool-call/output': { fetchToolOutput: async () => '' },
    '@/services/host': { host: { kind: 'web' } },
    '@/shared/ui/ZoomViewer': { ZoomViewer: ({ children }: { children: React.ReactNode }) => React.createElement('div', { 'data-viewer': '' }, children) },
    '@monkeyai/ui/components/dialog': { Dialog: ({ children }: { children: React.ReactNode }) => React.createElement(React.Fragment, null, children) },
    '@monkeyai/ui/components/image-generation': { ImageGeneration: ({ children, status, aspectRatio, statusText, onRetry }: { children: React.ReactNode; status: string; aspectRatio: string; statusText: string; onRetry?: () => void }) => React.createElement('div', { 'data-state': status, style: { aspectRatio } }, children, statusText, onRetry ? React.createElement('button', { onClick: onRetry }, '重试') : null) },
  })
  const { GeneratedImage } = loader.load(loader.source('features/sessions/GeneratedImage.tsx'))
  const { GeneratedImageRow } = loader.load(loader.source('features/sessions/GeneratedImageRow.tsx'))
  const container = document.createElement('div')
  document.body.append(container)
  const root = createRoot(container)
  t.after(async () => { await React.act(async () => root.unmount()); container.remove(); dom.close() })
  return {
    container,
    render: async (calls: ToolCallView[], sessionId = 'source') => {
      await React.act(async () => root.render(React.createElement(GeneratedImageRow, { label: '生成的图片' }, calls.map(value => React.createElement(GeneratedImage, { key: value.id, call: value, sessionId })))))
      await dom.reveal()
    },
    respond: (fn: typeof responder) => { responder = fn },
    buttons: () => [...container.querySelectorAll<HTMLButtonElement>('.message-generated-image-thumbnail')],
    main: () => container.querySelector<HTMLImageElement>('.message-generated-image-open img'),
    click: async (button: HTMLElement) => { await React.act(async () => button.click()); await dom.reveal() },
    key: async (button: HTMLElement, key: string) => { await React.act(async () => button.dispatchEvent(new window.KeyboardEvent('keydown', { key, bubbles: true }))); await dom.reveal() },
  }
}

test('单图保持原图比例和操作，多图只有一张主图及可选择缩略图', async t => {
  const f = await fixture(t)
  await f.render([call('one')])
  assert.equal(f.buttons().length, 0)
  assert.equal(f.container.querySelector('[data-gallery]'), null)
  assert.equal(f.container.querySelector<HTMLElement>('[data-state]')?.style.aspectRatio, '900 / 1600')
  await f.render([call('one'), call('two')])
  assert.equal(f.buttons().length, 2)
  assert.equal(f.container.querySelectorAll('.message-generated-image-open').length, 1)
  assert.equal(f.buttons()[0]!.getAttribute('aria-pressed'), 'true')
  assert.equal(f.buttons()[1]!.getAttribute('aria-label'), '生成的图片 2')
  assert.equal(f.container.querySelector<HTMLElement>('.message-generated-image-main [data-state]')?.style.aspectRatio, '1 / 1')
  await f.click(f.buttons()[1]!)
  assert.match(f.main()?.src ?? '', /two.png$/)
  assert.equal(f.buttons()[1]!.getAttribute('aria-pressed'), 'true')
  assert.equal(f.container.querySelectorAll('.message-generated-image-download').length, 1)
  await f.click(f.container.querySelector<HTMLElement>('.message-generated-image-open')!)
  assert.match(f.container.querySelector<HTMLImageElement>('[data-viewer] img')?.src ?? '', /two.png$/)
})

test('键盘可切到首尾并保留焦点，追加和状态更新不抢走选择', async t => {
  const f = await fixture(t)
  await f.render([call('one'), call('two'), call('three')])
  await f.key(f.buttons()[0]!, 'End')
  assert.match(f.main()?.src ?? '', /three.png$/)
  assert.equal(document.activeElement, f.buttons()[2])
  await f.key(f.buttons()[2]!, 'ArrowUp')
  assert.match(f.main()?.src ?? '', /two.png$/)
  await f.render([call('one'), call('two'), call('three'), call('four', 'in_progress')])
  assert.equal(f.buttons()[1]!.getAttribute('aria-pressed'), 'true')
  await f.key(f.buttons()[1]!, 'Home')
  assert.equal(f.buttons()[0]!.getAttribute('aria-pressed'), 'true')
  await f.key(f.buttons()[0]!, 'ArrowUp')
  assert.equal(f.buttons()[0]!.getAttribute('aria-pressed'), 'true')
  await f.click(f.buttons()[3]!)
  assert.equal(f.buttons()[3]!.getAttribute('aria-busy'), 'true')
  assert.equal(f.container.querySelector('.message-generated-image-main [data-state]')?.getAttribute('data-state'), 'generating')
  await f.render([call('one'), call('two'), call('three'), call('four')])
  assert.equal(f.buttons()[3]!.getAttribute('aria-pressed'), 'true')
  assert.match(f.main()?.src ?? '', /four.png$/)
  await f.render([call('one'), call('two')])
  assert.match(f.main()?.src ?? '', /one.png$/)
  assert.equal(f.buttons()[0]!.getAttribute('aria-pressed'), 'true')
})

test('缩略图读取失败不影响其他图片，选择后可重试且不沿用其他会话地址', async t => {
  const f = await fixture(t)
  f.respond(async params => {
    if (params.path.endsWith('two.png')) throw new Error('offline')
    return { url: 'http://localhost/' + params.sessionId + '/one.png' }
  })
  await f.render([call('one'), call('two'), call('failed', 'failed')])
  assert.match(f.main()?.src ?? '', /one.png$/)
  assert.equal(f.buttons()[1]!.getAttribute('data-state'), 'error')
  assert.equal(f.buttons()[2]!.getAttribute('data-state'), 'error')
  await f.click(f.buttons()[1]!)
  assert.match(f.container.querySelector('.message-generated-image-main')?.textContent ?? '', /图片暂时无法显示/)
  f.respond(async params => ({ url: 'http://localhost/' + params.sessionId + '/' + params.path.split('/').at(-1) }))
  const retry = [...f.container.querySelectorAll<HTMLButtonElement>('.message-generated-image-main button')].find(button => button.textContent === '重试')!
  await f.click(retry)
  assert.match(f.main()?.src ?? '', /source\/two.png$/)
  await f.render([call('one'), call('two')], 'other')
  assert.match(f.main()?.src ?? '', /other\/two.png$/)
  for (const image of f.container.querySelectorAll<HTMLImageElement>('img')) assert.ok(image.src.includes('/other/'))
})

test('缩略图滚轮不劫持对话，选中项超出可视范围时仅滚动缩略图栏', async t => {
  const f = await fixture(t)
  await f.render(Array.from({ length: 12 }, (_, index) => call('image-' + index)))
  const rail = f.container.querySelector<HTMLElement>('.message-generated-image-thumbnails')!
  Object.defineProperty(rail, 'clientHeight', { value: 200 })
  f.buttons().forEach((button, index) => Object.defineProperty(button, 'offsetTop', { value: index * 60 }))
  await f.key(f.buttons()[0]!, 'End')
  assert.ok(rail.scrollTop > 0)
  const event = new window.WheelEvent('wheel', { deltaY: 60, bubbles: true, cancelable: true })
  rail.dispatchEvent(event)
  assert.equal(event.defaultPrevented, false)
  await f.key(f.buttons()[11]!, 'Home')
  assert.equal(rail.scrollTop, 0)
})
