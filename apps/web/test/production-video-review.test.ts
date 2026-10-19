import assert from 'node:assert/strict'
import test from 'node:test'
import * as React from 'react'
import { createMarkdownDom } from './helpers/markdown-dom.ts'
import { createSourceLoader } from './helpers/load-source.ts'

async function setup(t: { after(fn: () => Promise<void>): void }) {
  const dom = createMarkdownDom(), { createRoot } = await import('react-dom/client')
  const cached: any[] = [], released: any[] = [], captures: any[] = [], readiness: boolean[] = []
  const video: any = { id: 'video', type: 'video', source: 'assets/videos/actual.mp4', durationMs: 6000, width: 400, height: 300, x: 0, y: 0, zIndex: 0 }
  const job: any = { id: 'v1', kind: 'video', title: '视频1', nodeId: 'video', status: 'completed', members: [{ shotId: 's1', sourceStartMs: 0, sourceEndMs: 2000 }], media: { kind: 'video', mode: 'first_last_to_video', references: [{ role: 'last_frame', nodeId: 'target' }] } }
  const root: any = { id: 'root', type: 'text', production: { jobs: [{ id: 's1', kind: 'storyboard', order: 1 }, job] } }
  const document: any = { nodes: [root, video, { id: 'target', type: 'image', source: 'assets/images/target.png' }] }
  const loader = createSourceLoader({
    '@/entities/design-canvas/store': { useDesignCanvas: { getState: () => ({ cacheProductionVideoFrame: (...args: any[]) => cached.push(args), releaseProductionVideoFrame: (...args: any[]) => released.push(args) }) } },
    './MediaProjectVisuals': { useWorkspaceMediaUrl: (_sid: string, path: string) => path ? `http://localhost.test/${path}` : undefined },
    './production-video-tail': { captureProductionVideoTail: (url: string, input: any, signal: AbortSignal) => new Promise<string>((resolve, reject) => { captures.push({ url, input, signal, resolve, reject }) }) },
  })
  const { ProductionVideoReview } = loader.load(loader.source('features/design-canvas/ProductionVideoReview.tsx'))
  const container = window.document.createElement('div'); window.document.body.append(container)
  const mount = createRoot(container), onReady = (ready: boolean) => readiness.push(ready)
  const render = async () => React.act(async () => mount.render(React.createElement(ProductionVideoReview, { sessionId: 's', designPath: '.monkeyai/design/c', document, root, job, confirmationId: 'q1', onReady })))
  t.after(async () => { await React.act(async () => mount.unmount()); container.remove(); dom.close() })
  await render()
  return { container, cached, captures, readiness, video, render, released }
}

test('native video review automatically captures the actual cut tail and waits for video plus image decoding', async t => {
  const f = await setup(t)
  assert.equal(f.captures.length, 1)
  assert.equal(f.captures[0].input.cutMs, 2000)
  assert.ok(f.captures[0].url.endsWith('/assets/videos/actual.mp4'))
  assert.equal(f.readiness.at(-1), false)
  assert.match(f.container.textContent ?? '', /不取文件多余尾段/)
  await React.act(async () => f.captures[0].resolve('data:image/jpeg;base64,actual-tail'))
  assert.equal(f.cached.length, 1)
  assert.equal(f.cached[0][1].confirmationId, 'q1')
  assert.equal(f.cached[0][1].dataUrl, 'data:image/jpeg;base64,actual-tail')
  const actual = f.container.querySelector<HTMLImageElement>('img[alt="视频1 实际剪辑尾帧"]')!
  assert.equal(actual.src, 'data:image/jpeg;base64,actual-tail')
  assert.ok(f.container.querySelector('img[alt="目标尾帧"]'))
  await React.act(async () => actual.dispatchEvent(new window.Event('load')))
  assert.equal(f.readiness.at(-1), false, '只有尾帧加载还不能冒充视频已可观看')
  await React.act(async () => f.container.querySelector('video')!.dispatchEvent(new window.Event('loadeddata')))
  assert.equal(f.readiness.at(-1), true)
})

test('video source changes cancel stale extraction and clear the previous confirmation cache', async t => {
  const f = await setup(t)
  f.video.source = 'assets/videos/replaced.mp4'
  await f.render()
  assert.equal(f.captures[0].signal.aborted, true)
  assert.deepEqual(f.released[0], ['s', 'q1'])
  assert.equal(f.captures.length, 2)
  await React.act(async () => f.captures[0].resolve('data:image/jpeg;base64,stale'))
  assert.equal(f.cached.length, 0)
  assert.equal(f.readiness.at(-1), false)
})

test('failed video extraction does not fall back to the planned image or auto retry; user can retry explicitly', async t => {
  const f = await setup(t)
  await React.act(async () => f.captures[0].reject(new Error('实际视频短于剪辑区间')))
  assert.match(f.container.querySelector('[role="alert"]')?.textContent ?? '', /实际视频短于剪辑区间/)
  assert.equal(f.cached.length, 0)
  assert.equal(f.captures.length, 1)
  assert.equal(f.readiness.at(-1), false)
  assert.equal(f.container.querySelector('img[alt="视频1 实际剪辑尾帧"]'), null)
  await React.act(async () => f.container.querySelector<HTMLButtonElement>('button')!.click())
  assert.equal(f.captures.length, 2)
})

test('tail capture reuses the existing decoder with exact cut timing and no silent time clamping', async () => {
  const calls: any[] = []
  const loader = createSourceLoader({ './video-frame-source': { captureVideoFrames: async (url: string, times: number[], options: any) => { calls.push({ url, times, options }); options.onFrame(0, 'data:image/jpeg;base64,actual') } } })
  const { captureProductionVideoTail } = loader.load(loader.source('features/design-canvas/production-video-tail.ts'))
  const input = { cutMs: 2000, members: [{ sourceStartMs: 0, sourceEndMs: 2000 }] }
  assert.equal(await captureProductionVideoTail('actual.mp4', input), 'data:image/jpeg;base64,actual')
  assert.deepEqual(calls[0].times, [1999])
  assert.equal(calls[0].options.endPaddingMs, 1)
  assert.equal(calls[0].options.strictTime, true)
  assert.equal(calls.length, 1)
})
