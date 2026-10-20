import assert from 'node:assert/strict'
import test from 'node:test'
import * as React from 'react'
import { createMarkdownDom } from './helpers/markdown-dom.ts'
import { createSourceLoader } from './helpers/load-source.ts'

async function setup(t: { after(fn: () => Promise<void>): void }) {
  const dom = createMarkdownDom(), { createRoot } = await import('react-dom/client')
  const frames: any[] = [], captures: any[] = []
  const video: any = { id: 'video', type: 'video', source: 'assets/videos/actual.mp4', durationMs: 6000, width: 400, height: 300, x: 0, y: 0, zIndex: 0 }
  const job: any = { id: 'v1', kind: 'video', title: '视频1', nodeId: 'video', status: 'completed', members: [{ shotId: 's1', sourceStartMs: 0, sourceEndMs: 2000 }], media: { kind: 'video', mode: 'first_last_to_video', references: [{ role: 'last_frame', nodeId: 'target' }] } }
  const root: any = { id: 'root', type: 'text', production: { jobs: [{ id: 's1', kind: 'storyboard', order: 1 }, job] } }
  const document: any = { nodes: [root, video, { id: 'target', type: 'image', source: 'assets/images/target.png' }] }
  const loader = createSourceLoader({
    './MediaProjectVisuals': { useWorkspaceMediaUrl: (_sid: string, path: string) => path ? `http://localhost.test/${path}` : undefined },
    './production-video-tail': { captureProductionVideoTail: (url: string, input: any, signal: AbortSignal) => new Promise<string>((resolve, reject) => { captures.push({ url, input, signal, resolve, reject }) }) },
  })
  const { ProductionVideoReview } = loader.load(loader.source('features/design-canvas/ProductionVideoReview.tsx'))
  const container = window.document.createElement('div'); window.document.body.append(container)
  const mount = createRoot(container), onFrame = (frame: any) => frames.push(frame)
  const render = async () => React.act(async () => mount.render(React.createElement(ProductionVideoReview, { sessionId: 's', designPath: '.monkeyai/design/c', document, root, job, onFrame })))
  t.after(async () => { await React.act(async () => mount.unmount()); container.remove(); dom.close() })
  await render()
  return { container, frames, captures, video, job, root, render }
}

test('card video review automatically captures the actual cut tail and waits for video plus image decoding', async t => {
  const f = await setup(t)
  assert.equal(f.captures.length, 1)
  assert.equal(f.captures[0].input.cutMs, 2000)
  assert.ok(f.captures[0].url.endsWith('/assets/videos/actual.mp4'))
  assert.equal(f.frames.at(-1), undefined)
  assert.match(f.container.textContent ?? '', /不取文件多余尾段/)
  await React.act(async () => f.captures[0].resolve('data:image/jpeg;base64,actual-tail'))
  assert.equal(f.frames.at(-1), undefined, '完成截帧还不能替代真实视频与图片解码')
  const actual = f.container.querySelector<HTMLImageElement>('img[alt="视频1 实际剪辑尾帧"]')!
  assert.equal(actual.src, 'data:image/jpeg;base64,actual-tail')
  assert.ok(f.container.querySelector('img[alt="目标尾帧"]'))
  await React.act(async () => actual.dispatchEvent(new window.Event('load')))
  assert.equal(f.frames.at(-1), undefined, '只有尾帧加载还不能冒充视频已可观看')
  await React.act(async () => f.container.querySelector('video')!.dispatchEvent(new window.Event('loadeddata')))
  assert.equal(f.frames.at(-1).data_url, 'data:image/jpeg;base64,actual-tail')
  assert.equal(f.frames.at(-1).input.cutMs, 2000)
})

test('review plays the full four-second source past a 2.5-second cut without changing the accepted tail', async t => {
  const f = await setup(t)
  f.video.durationMs = 4000; f.job.members[0].sourceEndMs = 2500
  await f.render()
  const player = f.container.querySelector('video')!, toggle = f.container.querySelector<HTMLInputElement>('input[type="checkbox"]')!
  let pauses = 0
  player.pause = () => { pauses++ }
  assert.equal(toggle.checked, false)
  await React.act(async () => player.dispatchEvent(new window.Event('loadedmetadata')))
  assert.equal(player.currentTime, 0)
  for (const seconds of [2.5, 2.8, 3.9]) {
    player.currentTime = seconds
    await React.act(async () => player.dispatchEvent(new window.Event('timeupdate')))
    assert.equal(pauses, 0, '完整预览不能在剪辑出点提前暂停')
    assert.equal(player.currentTime, seconds, '完整预览不能跳回剪辑尾帧')
  }
  await React.act(async () => player.dispatchEvent(new window.Event('play')))
  assert.equal(player.currentTime, 3.9, '在出点后继续播放不能被重置到开头')
  player.currentTime = 4
  await React.act(async () => player.dispatchEvent(new window.Event('ended')))
  assert.equal(player.currentTime, 4, '自然结束停在原视频结尾')
  await React.act(async () => f.captures.at(-1).resolve('data:image/jpeg;base64,cut-tail'))
  await React.act(async () => {
    player.dispatchEvent(new window.Event('loadeddata'))
    f.container.querySelector('img[alt="视频1 实际剪辑尾帧"]')!.dispatchEvent(new window.Event('load'))
  })
  assert.equal(f.frames.at(-1).input.cutMs, 2500, '观看完整素材不改变尾帧与验收输入')
  assert.equal(f.frames.at(-1).data_url, 'data:image/jpeg;base64,cut-tail')
})

test('cut-only preview keeps its bounds and switching back restores full playback without recapturing', async t => {
  const f = await setup(t)
  f.job.members[0].sourceStartMs = 1000; f.job.members[0].sourceEndMs = 2500
  await f.render()
  const player = f.container.querySelector('video')!, toggle = f.container.querySelector<HTMLInputElement>('input[type="checkbox"]')!
  let pauses = 0
  player.pause = () => { pauses++ }
  const captures = f.captures.length
  await React.act(async () => toggle.click())
  assert.equal(toggle.checked, true)
  assert.equal(pauses, 1, '切换范围先暂停播放')
  assert.equal(player.currentTime, 1, '剪辑预览从实际入点开始')
  player.currentTime = 2.6
  await React.act(async () => player.dispatchEvent(new window.Event('timeupdate')))
  assert.equal(pauses, 2)
  assert.equal(player.currentTime, 2.499, '仅剪辑预览停在实际使用区间的尾帧')
  await React.act(async () => player.dispatchEvent(new window.Event('play')))
  assert.equal(player.currentTime, 1, '剪辑结束后可重新播放')
  await React.act(async () => toggle.click())
  assert.equal(toggle.checked, false)
  assert.equal(player.currentTime, 0, '完整预览从原视频开头开始')
  player.currentTime = 3
  await React.act(async () => player.dispatchEvent(new window.Event('timeupdate')))
  assert.equal(pauses, 3, '回到完整预览后出点不再暂停')
  assert.equal(player.currentTime, 3)
  assert.equal(f.captures.length, captures, '切换播放范围不重取尾帧')
  assert.equal(f.container.querySelector('video'), player, '切换范围不重建播放器')
})

test('cut-only preview preserves final shot order for non-contiguous source ranges', async t => {
  const f = await setup(t)
  f.root.production.jobs.unshift({ id: 's2', kind: 'storyboard', order: 2 })
  f.job.members = [{ shotId: 's2', sourceStartMs: 1000, sourceEndMs: 2000 }, { shotId: 's1', sourceStartMs: 4000, sourceEndMs: 5000 }]
  await f.render()
  const player = f.container.querySelector('video')!, toggle = f.container.querySelector<HTMLInputElement>('input[type="checkbox"]')!
  let pauses = 0, plays = 0
  player.pause = () => { pauses++ }; player.play = async () => { plays++ }
  await React.act(async () => toggle.click())
  assert.equal(player.currentTime, 4)
  player.currentTime = 5
  await React.act(async () => player.dispatchEvent(new window.Event('timeupdate')))
  assert.equal(player.currentTime, 1, '按最终镜序切换，不按素材时间排序')
  assert.equal(plays, 1)
  player.currentTime = 2
  await React.act(async () => player.dispatchEvent(new window.Event('timeupdate')))
  assert.equal(player.currentTime, 1.999)
  assert.equal(pauses, 2)
  assert.equal(f.captures.at(-1).input.cutMs, 2000)
})

test('video source changes cancel stale extraction and invalidate the previous review frame', async t => {
  const f = await setup(t)
  f.video.source = 'assets/videos/replaced.mp4'
  await f.render()
  assert.equal(f.captures[0].signal.aborted, true)
  assert.equal(f.captures.length, 2)
  await React.act(async () => f.captures[0].resolve('data:image/jpeg;base64,stale'))
  assert.equal(f.frames.filter(Boolean).length, 0)
  assert.equal(f.frames.at(-1), undefined)
})

test('failed video extraction does not fall back to the planned image or auto retry; user can retry explicitly', async t => {
  const f = await setup(t)
  await React.act(async () => f.captures[0].reject(new Error('实际视频短于剪辑区间')))
  assert.match(f.container.querySelector('[role="alert"]')?.textContent ?? '', /实际视频短于剪辑区间/)
  assert.equal(f.frames.filter(Boolean).length, 0)
  assert.equal(f.captures.length, 1)
  assert.equal(f.frames.at(-1), undefined)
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
