/**
 * [INPUT]: 图片生成记录、真实 React DOM 与限时文件读取替身。
 * [OUTPUT]: 验证安全提取、无成功提示和底部描述的对话生成面、按原图比例限制尺寸、实际尺寸纠偏，以及容器内失败提示与重试。
 * [POS]: 对话图片预览回归，不调用生图模型，点阵组件用可观察替身。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import * as React from 'react'
import type { ToolCallView } from '../src/entities/tool-call/types.ts'
import { generatedImage, imageGenerationAspect, imageGenerationPrompt, imageGenerationResolution, isImageGeneration } from '../src/features/sessions/generated-image.ts'
import { createSourceLoader, fakeTranslation } from './helpers/load-source.ts'
import { createMarkdownDom } from './helpers/markdown-dom.ts'

const path = '.monkeyai/media/generated/sunset.png'
const output = JSON.stringify({ source_path: path, mime_type: 'image/png', width: 1920, height: 1080 })
const call: ToolCallView = { id: 'image', name: 'mcp__monkeyai-media__media_generate_image', title: '生成图片', status: 'completed', input: { prompt: 'a quiet mountain', parameters: { aspect_ratio: '16:9' } }, output }

test('only image generation calls and safe generated-image files qualify for inline preview', () => {
  assert.equal(isImageGeneration(call), true)
  assert.equal(isImageGeneration({ ...call, name: 'media_edit_image' }), true)
  assert.equal(isImageGeneration({ ...call, name: 'mcp__design__media_generate_image' }), true)
  for (const name of ['Read', 'media_generate_video']) assert.equal(isImageGeneration({ ...call, name }), false)
  assert.equal(isImageGeneration(undefined), false)
  assert.deepEqual(generatedImage(output), { path, width: 1920, height: 1080 })
  assert.equal(imageGenerationPrompt(call.input), 'a quiet mountain')
  assert.equal(imageGenerationAspect(call.input), '16 / 9')
  assert.equal(imageGenerationAspect(undefined, { path, width: 1920, height: 1080 }), '1920 / 1080')
  assert.equal(imageGenerationResolution({ path, width: 1920, height: 1080 }), '1920 × 1080')
  assert.equal(imageGenerationResolution({ path }), '')
  for (const value of ['null', '[]', 'true', '{', '{}', JSON.stringify({ source_path: path, mime_type: 'text/html' })]) assert.equal(generatedImage(value), undefined)
  for (const invalid of ['../secret.png', '/tmp/sunset.png', 'https://example.test/sunset.png', '.monkeyai/media/generated/../secret.png', '.monkeyai/media/generated/sunset.png?x=1', '.monkeyai/media/generated/sunset.html', '.monkeyai/media/generated/sunset.mp4']) {
    assert.equal(generatedImage(JSON.stringify({ source_path: invalid })), undefined)
  }
  assert.equal(generatedImage(JSON.stringify({ source_path: path.replace('.png', '.webp'), mime_type: 'image/webp' }))?.path.endsWith('.webp'), true)
  assert.equal(generatedImage(JSON.stringify({ source_path: path.replace('.png', '.jpg'), mime_type: 'image/jpeg' }))?.path.endsWith('.jpg'), true)
})

async function fixture(t: { after(fn: () => Promise<void> | void): void }) {
  const dom = createMarkdownDom()
  const { createRoot } = await import('react-dom/client')
  const requests: { method: string; params: { sessionId: string; path: string } }[] = []
  let responder = async (_params: { sessionId: string; path: string }): Promise<{ url: string }> => ({ url: 'http://localhost/files/sunset.png' })
  const loader = createSourceLoader({
    '@hugeicons/react': { HugeiconsIcon: () => null },
    '@hugeicons/core-free-icons': {},
    'react-i18next': fakeTranslation(),
    '@/services/acp': { connect: async () => ({ request: async (method: string, params: { sessionId: string; path: string }) => { requests.push({ method, params }); return responder(params) } }) },
    '@/services/acp/files': { clientFiles: { isRemote: () => false } },
    '@/entities/tool-call/output': { fetchToolOutput: async () => output },
    '@/services/host': { host: { kind: 'web', saveFile: async () => ({ saved: true }) } },
    '@/shared/ui/ZoomViewer': { ZoomViewer: ({ children }: { children: React.ReactNode }) => React.createElement('div', null, children) },
    '@monkeyai/ui/components/dialog': { Dialog: ({ children }: { children: React.ReactNode }) => React.createElement('div', null, children) },
    '@monkeyai/ui/components/image-generation': {
      ImageGeneration: ({ status, statusText, showStatus = true, prompt, aspectRatio, onRetry, retryLabel, children }: { status: string; statusText?: string; showStatus?: boolean; prompt?: string; aspectRatio?: string; onRetry?: () => void; retryLabel?: string; children?: React.ReactNode }) => React.createElement('div', { 'data-slot': 'image-generation', 'data-state': status }, showStatus ? statusText : null, prompt ? React.createElement('p', null, prompt) : null, onRetry ? React.createElement('button', { type: 'button', onClick: onRetry }, retryLabel) : null, React.createElement('div', { role: 'img', style: { aspectRatio } }, children)),
    },
  })
  const { GeneratedImage } = loader.load(loader.source('features/sessions/GeneratedImage.tsx')) as { GeneratedImage: React.ComponentType<{ sessionId: string; call: ToolCallView }> }
  const container = document.createElement('div')
  document.body.append(container)
  const root = createRoot(container)
  t.after(async () => { await React.act(async () => root.unmount()); container.remove(); dom.close() })
  return {
    container, requests,
    reveal: () => dom.reveal(),
    render: (value = call) => React.act(async () => root.render(React.createElement(GeneratedImage, { sessionId: 'source', call: value }))),
    respond: (fn: typeof responder) => { responder = fn },
  }
}

test('an in-progress image call reserves the generation surface before any file exists', async t => {
  const f = await fixture(t)
  await f.render({ ...call, status: 'in_progress', output: undefined })
  const surface = f.container.querySelector('[data-slot="image-generation"]')
  assert.equal(surface?.getAttribute('data-state'), 'generating')
  assert.doesNotMatch(surface?.textContent ?? '', /正在生成图片/)
  assert.doesNotMatch(surface?.textContent ?? '', /a quiet mountain/)
  assert.equal(f.container.querySelector('img'), null)
  assert.equal(f.requests.length, 0)
})

test('image surfaces retain landscape, square, portrait and extreme aspect ratios within both size limits', async t => {
  const f = await fixture(t)
  for (const [width, height] of [[1920, 1080], [2048, 2048], [1080, 1920], [4000, 200], [200, 4000]]) {
    await f.render({ ...call, output: JSON.stringify({ source_path: path, width, height }) })
    const section = f.container.querySelector<HTMLElement>('.message-generated-image')!
    assert.equal(Number(section.style.getPropertyValue('--generated-image-aspect')), width / height)
    assert.equal(f.container.querySelector<HTMLElement>('[role="img"]')?.style.aspectRatio, `${width} / ${height}`)
  }
  await f.render({ ...call, status: 'in_progress', output: undefined })
  assert.equal(f.container.querySelector<HTMLElement>('[role="img"]')?.style.aspectRatio, '16 / 9')
})

test('loaded image dimensions override missing or incorrect metadata without leaking into the next result', async t => {
  const f = await fixture(t)
  for (const metadata of [{}, { width: 1920, height: 1080 }]) {
    await f.render({ ...call, output: JSON.stringify({ source_path: path, ...metadata }) })
    await f.reveal()
    const image = f.container.querySelector('img')!
    Object.defineProperties(image, {
      naturalWidth: { configurable: true, value: 2048 },
      naturalHeight: { configurable: true, value: 2048 },
    })
    await React.act(async () => image.dispatchEvent(new window.Event('load')))
    assert.equal(f.container.querySelector<HTMLElement>('[role="img"]')?.style.aspectRatio, '2048 / 2048')
    assert.equal(f.container.querySelector<HTMLElement>('.message-generated-image')?.style.getPropertyValue('--generated-image-aspect'), '1')
  }
  await f.render({ ...call, id: 'portrait', output: JSON.stringify({ source_path: path, width: 1080, height: 1920 }) })
  assert.equal(f.container.querySelector<HTMLElement>('[role="img"]')?.style.aspectRatio, '1080 / 1920')
  assert.equal(Number(f.container.querySelector<HTMLElement>('.message-generated-image')?.style.getPropertyValue('--generated-image-aspect')), 1080 / 1920)
})

test('a completed image appears in the same surface and a failed read can be retried', async t => {
  const f = await fixture(t)
  f.respond(async () => { throw new Error('offline') })
  await f.render()
  await f.reveal()
  await React.act(async () => { await Promise.resolve(); await Promise.resolve() })
  assert.equal(f.container.querySelector('[data-state="error"]')?.textContent, '')
  assert.match(f.container.querySelector('.message-generated-image-status[role="alert"]')?.textContent ?? '', /图片暂时无法显示/)
  f.respond(async () => ({ url: 'http://localhost/files/sunset.png' }))
  const retry = [...f.container.querySelectorAll('button')].find(button => button.textContent === '重试')
  assert.ok(retry)
  assert.ok(retry.closest('.message-generated-image-status'))
  await React.act(async () => { retry.click(); await Promise.resolve(); await Promise.resolve() })
  const image = f.container.querySelector('img')
  assert.equal(image?.getAttribute('src'), 'http://localhost/files/sunset.png')
  assert.doesNotMatch(f.container.textContent ?? '', /图片已生成|a quiet mountain/)
  assert.equal(f.container.querySelector('.message-generated-image-status'), null)
})
