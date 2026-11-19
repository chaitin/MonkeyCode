/**
 * [INPUT]: 真实媒体组和视频播放器，隔离 DOM、文件地址与首帧解码。
 * [OUTPUT]: 验证单视频不变、多视频切换、生成完成、旧播放释放、重试和缩略图解码器回收。
 * [POS]: 多视频行为回归，不调用生成模型。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
import { test, type TestContext } from 'node:test'
import assert from 'node:assert/strict'
import * as React from 'react'
import type { ToolCallView } from '../src/entities/tool-call/types.ts'
import { createSourceLoader, fakeTranslation } from './helpers/load-source.ts'
import { createMarkdownDom } from './helpers/markdown-dom.ts'

const call = (id: string, status: ToolCallView['status'] = 'completed'): ToolCallView => ({
  id, name: 'media_generate_video', title: '生成视频', status,
  ...(status === 'completed' ? { output: JSON.stringify({ source_path: '.monkeyai/media/generated/' + id + '.mp4', width: 720, height: 1280, duration_ms: 5000 }) } : {}),
})

async function fixture(t: TestContext) {
  const dom = createMarkdownDom()
  const { createRoot } = await import('react-dom/client')
  const paused: HTMLMediaElement[] = []
  const released: string[] = []
  const requests: string[] = []
  let fail = false
  t.mock.method(window.HTMLMediaElement.prototype, 'pause', function (this: HTMLMediaElement) { paused.push(this) })
  t.mock.method(globalThis, 'fetch', async () => new Response(null))
  const loader = createSourceLoader({
    'react-i18next': fakeTranslation(),
    '@hugeicons/react': { HugeiconsIcon: () => null },
    '@hugeicons/core-free-icons': {},
    '@/entities/tool-call/output': { fetchToolOutput: async () => '' },
    '@/shared/workspace-video': {
      workspaceVideoUrl: async (session: string, path: string) => {
        requests.push(session + '/' + path)
        if (fail) throw new Error('offline')
        return 'http://localhost/' + session + '/' + path
      },
      releaseWorkspaceVideoUrl: (url: string) => released.push(url),
      videoErrorKey: () => 'video.unavailable',
      downloadWorkspaceVideo: async () => {},
    },
    './GeneratedVideoThumbnail': { GeneratedVideoThumbnail: ({ path }: { path: string }) => React.createElement('img', { src: 'http://localhost/' + path, alt: '' }) },
    '@monkeyai/ui/components/image-generation': { ImageGeneration: ({ status }: { status: string }) => React.createElement('div', { 'data-state': status }) },
  })
  const { GeneratedVideo } = loader.load(loader.source('features/sessions/GeneratedVideo.tsx'))
  const { GeneratedImageRow } = loader.load(loader.source('features/sessions/GeneratedImageRow.tsx'))
  const container = document.createElement('div')
  document.body.append(container)
  const root = createRoot(container)
  t.after(async () => { await React.act(async () => root.unmount()); container.remove(); dom.close() })
  return {
    container, paused, released, requests, loader, dom,
    fail: (value: boolean) => { fail = value },
    render: async (calls: ToolCallView[], sessionId = 'source') => {
      await React.act(async () => root.render(React.createElement(GeneratedImageRow, { label: '视频预览', media: 'video' }, calls.map(value => React.createElement(GeneratedVideo, { key: value.id, sessionId, call: value })))))
      await dom.reveal()
    },
    buttons: () => [...container.querySelectorAll<HTMLButtonElement>('.message-generated-image-thumbnail')],
    click: async (element: HTMLElement) => { await React.act(async () => element.click()); await dom.reveal() },
    key: async (element: HTMLElement, key: string) => { await React.act(async () => element.dispatchEvent(new window.KeyboardEvent('keydown', { key, bubbles: true }))); await dom.reveal() },
  }
}

test('单视频保留播放器，多视频共用主预览，切换时停止并释放旧视频', async t => {
  const f = await fixture(t)
  await f.render([call('one')])
  assert.equal(f.buttons().length, 0)
  assert.ok(f.container.querySelector('.message-video'))
  await f.render([call('one'), call('two')])
  assert.equal(f.buttons().length, 2)
  assert.equal(f.buttons()[1]!.getAttribute('aria-label'), '视频预览 2')
  const previous = f.container.querySelector('video')!
  assert.equal(f.container.querySelectorAll('video').length, 1)
  await f.click(f.buttons()[1]!)
  assert.equal(f.buttons()[1]!.getAttribute('aria-pressed'), 'true')
  assert.ok(f.paused.includes(previous))
  assert.equal(previous.getAttribute('src'), null)
  assert.ok(f.released.some(url => url.endsWith('/one.mp4')))
  assert.ok(f.container.querySelector('video')!.src.endsWith('/two.mp4'))
  assert.equal(f.container.querySelector('video')!.autoplay, false)
  assert.equal(f.container.querySelectorAll('.message-video-download').length, 1)
})

test('方向键保留焦点，追加、生成完成和结果补全不抢走选择', async t => {
  const f = await fixture(t)
  await f.render([call('one'), call('two', 'in_progress')])
  await f.key(f.buttons()[0]!, 'End')
  assert.equal(document.activeElement, f.buttons()[1])
  assert.equal(f.buttons()[1]!.getAttribute('aria-busy'), 'true')
  assert.equal(f.container.querySelector('.message-generated-image-main [data-state]')?.getAttribute('data-state'), 'generating')
  await f.render([call('one'), call('two'), call('three')])
  assert.equal(f.buttons()[1]!.getAttribute('aria-pressed'), 'true')
  const video = f.container.querySelector('video')
  await f.render([call('one'), { ...call('two'), output: JSON.stringify({ ...JSON.parse(call('two').output!), usage: 2 }) }, call('three')])
  assert.equal(f.container.querySelector('video'), video)
  await f.key(f.buttons()[1]!, 'ArrowDown')
  assert.ok(f.container.querySelector('video')!.src.endsWith('/three.mp4'))
  await f.key(f.buttons()[2]!, 'Home')
  assert.equal(f.buttons()[0]!.getAttribute('aria-pressed'), 'true')
})

test('主视频读取失败可以重试，切换会话不沿用旧地址', async t => {
  const f = await fixture(t)
  f.fail(true)
  await f.render([call('one'), call('two')])
  assert.ok(f.container.querySelector('[role="alert"]'))
  f.fail(false)
  const retry = [...f.container.querySelectorAll('button')].find(button => button.textContent === 'session.retry')!
  await f.click(retry)
  assert.ok(f.container.querySelector('video'))
  await f.render([call('one'), call('two')], 'other')
  assert.ok(f.container.querySelector('video')!.src.includes('/other/'))
})

test('缩略图读取首帧后释放解码器与地址，卸载后迟到地址同样回收', async t => {
  const dom = createMarkdownDom()
  const { createRoot } = await import('react-dom/client')
  const videos: HTMLVideoElement[] = []
  const released: string[] = []
  const create = document.createElement.bind(document)
  t.mock.method(document, 'createElement', ((tag: string) => {
    const element = create(tag)
    if (tag === 'video') {
      videos.push(element as HTMLVideoElement)
      Object.defineProperties(element, { videoWidth: { value: 1920 }, videoHeight: { value: 1080 } })
    }
    return element
  }) as typeof document.createElement)
  t.mock.method(window.HTMLCanvasElement.prototype, 'getContext', (() => ({ drawImage() {} })) as unknown as typeof window.HTMLCanvasElement.prototype.getContext)
  t.mock.method(window.HTMLCanvasElement.prototype, 'toDataURL', () => 'data:image/jpeg;base64,frame')
  let resolve!: (url: string) => void
  let delayed = false
  const loader = createSourceLoader({
    '@/shared/workspace-video': {
      workspaceVideoUrl: async () => delayed ? new Promise<string>(accept => { resolve = accept }) : 'http://localhost/one.mp4',
      releaseWorkspaceVideoUrl: (url: string) => released.push(url),
    },
  })
  const { GeneratedVideoThumbnail } = loader.load(loader.source('features/sessions/GeneratedVideoThumbnail.tsx'))
  const container = create('div')
  document.body.append(container)
  const root = createRoot(container)
  t.after(async () => { await React.act(async () => root.unmount()); container.remove(); dom.close() })
  await React.act(async () => root.render(React.createElement(GeneratedVideoThumbnail, { sessionId: 's', path: 'one.mp4' })))
  await React.act(async () => videos[0]!.dispatchEvent(new window.Event('loadeddata')))
  assert.ok(container.querySelector('img'))
  assert.equal(videos[0]!.getAttribute('src'), null)
  assert.deepEqual(released, ['http://localhost/one.mp4'])
  delayed = true
  await React.act(async () => root.render(React.createElement(GeneratedVideoThumbnail, { key: 'new', sessionId: 's', path: 'two.mp4' })))
  await React.act(async () => root.render(null))
  await React.act(async () => resolve('http://localhost/two.mp4'))
  assert.equal(videos[1]!.getAttribute('src'), null)
  assert.ok(released.includes('http://localhost/two.mp4'))
})
