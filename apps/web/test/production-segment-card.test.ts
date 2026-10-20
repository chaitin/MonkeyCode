import assert from 'node:assert/strict'
import test from 'node:test'
import * as React from 'react'
import { productionVideoInput } from '@monkeyai/protocol'
import { createMarkdownDom } from './helpers/markdown-dom.ts'
import { createSourceLoader } from './helpers/load-source.ts'

function fixture() {
  const root: any = { id: 'root', type: 'text', content: '剧本', production: { version: 1, revision: 4, stage: 'film', sealed: true, targetDurationMs: 4000, jobs: [
    ...[1, 2].map(i => ({ id: `shot${i}`, kind: 'storyboard', nodeId: `shot${i}`, title: `分镜${i}`, durationMs: 2000, order: i, status: 'completed', dependsOn: [] })),
    ...[1, 2].map(i => ({ id: `v${i}`, kind: 'video', nodeId: `video${i}`, segmentGroupId: `group${i}`, title: `片段${i}`, status: i === 1 ? 'completed' : 'pending', dependsOn: i === 2 ? ['v1'] : [], members: [{ shotId: `shot${i}`, sourceStartMs: 0, sourceEndMs: 2000 }] })),
  ] } }
  const document: any = { id: 'c', nodes: [root, ...[1, 2].map(i => ({ id: `group${i}`, type: 'group', title: '已改名', width: 300, height: 220 })), { id: 'video1', type: 'video', groupId: 'group1', source: 'assets/videos/actual.mp4', durationMs: 4000 }, ...[1, 2].map(i => ({ id: `shot${i}`, type: 'text', content: '时长：2秒' }))] }
  const first = root.production.jobs.find((job: any) => job.id === 'v1')
  const accept = () => {
    first.videoReview = { input: productionVideoInput(root.production, first, document.nodes), decision: 'accepted', tailFrame: { nodeId: 'tail', source: 'assets/images/tail.png', captureMs: 1999 } }
    document.nodes.push({ id: 'tail', type: 'image', source: 'assets/images/tail.png' })
  }
  return { root, document, first, accept }
}

test('segment cards allow independent generation while acceptance and optional next navigation use real results', () => {
  const f = fixture(), loader = createSourceLoader({})
  const { productionSegmentAction } = loader.load(loader.source('features/design-canvas/production-workflow.ts'))
  assert.equal(productionSegmentAction(f.document, 'group1').action, 'review')
  assert.equal(productionSegmentAction(f.document, 'group2').action, 'continue', '前段未验收也可选择本段')
  f.accept()
  assert.equal(productionSegmentAction(f.document, 'group1').action, 'next')
  f.first.nextSegmentRequested = true
  assert.equal(productionSegmentAction(f.document, 'group1').action, 'next', '旧的点击记录不能隐藏下一段导航')
  assert.equal(productionSegmentAction(f.document, 'group2').action, 'continue')
  f.document.nodes.find((node: any) => node.id === 'video1').source = 'assets/videos/replaced.mp4'
  assert.equal(productionSegmentAction(f.document, 'group1').action, 'review', '换素材必须重新确认')
  f.first.segmentGroupId = 'new-group'
  f.document.nodes.find((node: any) => node.id === 'video1').groupId = 'new-group'
  f.root.production.revisions = [{ baseJobs: [{ ...f.first, segmentGroupId: 'group1', nodeId: 'old-video' }] }]
  assert.equal(productionSegmentAction(f.document, 'group1'), undefined, '当前版操作不挂到历史组')
})

test('an empty bound card never borrows acceptance from a video stored in another group', () => {
  const f = fixture(), loader = createSourceLoader({})
  const { productionSegmentAction } = loader.load(loader.source('features/design-canvas/production-workflow.ts'))
  f.accept()
  f.document.nodes.push({ id: 'empty-bound-group', type: 'group', title: '错误的空卡片' })
  f.first.segmentGroupId = 'empty-bound-group'
  const action = productionSegmentAction(f.document, 'empty-bound-group')
  assert.equal(action.status, '视频在其他位置')
  assert.equal(action.action, 'locate', '定位原视频，不误报已确认或启动重复生成')
  assert.equal(productionSegmentAction(f.document, 'group1').action, 'next', '真实视频所在组仍保留正确动作')
  f.document.nodes.find((node: any) => node.id === 'video1').groupId = 'empty-bound-group'
  assert.equal(productionSegmentAction(f.document, 'empty-bound-group').status, '已确认')
  assert.equal(productionSegmentAction(f.document, 'empty-bound-group').action, 'next')
})

test('card review requires visible actual video and tail, submits once without chat, and retains failures for retry', async t => {
  const dom = createMarkdownDom(), { createRoot } = await import('react-dom/client')
  Object.defineProperty(window, 'PointerEvent', { configurable: true, value: class extends window.MouseEvent { pointerType = 'mouse'; pointerId = 1; isPrimary = true } })
  const f = fixture(), calls: any[] = [], captures: string[] = []
  let closed = 0, release!: () => void, fail = true, commit = false
  const production = async (...args: any[]) => {
    calls.push(args)
    if (fail) throw new Error('production_revision_conflict')
    await new Promise<void>(resolve => { release = resolve })
    if (commit) f.accept()
    return f.document
  }
  const loader = createSourceLoader({
    '@hugeicons/react': { HugeiconsIcon: () => null }, '@hugeicons/core-free-icons': {},
    '@/entities/design-canvas/store': { useDesignCanvas: { getState: () => ({ production }) } },
    './MediaProjectVisuals': { useWorkspaceMediaUrl: (_session: string, path: string) => `http://localhost.test/${path}` },
    './production-video-tail': { captureProductionVideoTail: async (url: string) => { captures.push(url); return 'data:image/png;base64,actual-tail' } },
  })
  const { ProductionSegmentReviewDialog } = loader.load(loader.source('features/design-canvas/ProductionSegmentReviewDialog.tsx'))
  const container = document.createElement('div'); document.body.append(container)
  const mount = createRoot(container)
  t.after(async () => { release?.(); await React.act(async () => mount.unmount()); container.remove(); dom.close() })
  const render = () => React.act(async () => mount.render(React.createElement(ProductionSegmentReviewDialog, { sessionId: 's', designPath: '.monkeyai/design/c', document: f.document, root: f.root, job: f.first, onClose: () => { closed++ } })))
  const confirm = () => [...document.querySelectorAll<HTMLButtonElement>('button')].find(button => button.textContent === '确认此片段')!
  await render()
  assert.equal(confirm().disabled, true)
  assert.match(captures[0]!, /assets\/videos\/actual\.mp4$/)
  await React.act(async () => document.querySelector('video')!.dispatchEvent(new window.Event('loadeddata')))
  assert.equal(confirm().disabled, true)
  await React.act(async () => document.querySelector('img')!.dispatchEvent(new window.Event('load')))
  assert.equal(confirm().disabled, false)
  await React.act(async () => confirm().click())
  assert.equal(closed, 0)
  assert.match(document.querySelector('[role="alert"]')!.textContent!, /确认未保存/)
  assert.equal(confirm().disabled, false)
  fail = false
  await React.act(async () => { confirm().click(); confirm().click() })
  assert.equal(calls.length, 2, '失败一次和重试一次，连点不重复提交')
  assert.deepEqual(calls[1], ['s', { root_id: 'root', job_id: 'v1', action: 'accept_segment', expected_revision: 4, review_frame: { input: productionVideoInput(f.root.production, f.first, f.document.nodes), data_url: 'data:image/png;base64,actual-tail' } }])
  await React.act(async () => release())
  assert.equal(closed, 0, '响应成功但验收未落盘，不能当作已确认')
  assert.match(document.querySelector('[role="alert"]')!.textContent!, /尚未保存/)
  commit = true
  await React.act(async () => { confirm().click(); confirm().click() })
  assert.equal(calls.length, 3)
  await React.act(async () => release())
  assert.equal(closed, 1)
})

test('changing the actual video resets card review readiness and rejects the old capture', async t => {
  const dom = createMarkdownDom(), { createRoot } = await import('react-dom/client')
  Object.defineProperty(window, 'PointerEvent', { configurable: true, value: class extends window.MouseEvent { pointerType = 'mouse'; pointerId = 1; isPrimary = true } })
  const f = fixture(), calls: any[] = []
  const loader = createSourceLoader({
    '@hugeicons/react': { HugeiconsIcon: () => null }, '@hugeicons/core-free-icons': {},
    '@/entities/design-canvas/store': { useDesignCanvas: { getState: () => ({ production: async (...args: any[]) => { calls.push(args) } }) } },
    './MediaProjectVisuals': { useWorkspaceMediaUrl: (_session: string, path: string) => `http://localhost.test/${path}` },
    './production-video-tail': { captureProductionVideoTail: async () => 'data:image/png;base64,actual-tail' },
  })
  const { ProductionSegmentReviewDialog } = loader.load(loader.source('features/design-canvas/ProductionSegmentReviewDialog.tsx'))
  const container = document.createElement('div'); document.body.append(container)
  const mount = createRoot(container)
  t.after(async () => { await React.act(async () => mount.unmount()); container.remove(); dom.close() })
  const render = () => React.act(async () => mount.render(React.createElement(ProductionSegmentReviewDialog, { sessionId: 's', designPath: '.monkeyai/design/c', document: f.document, root: f.root, job: f.first, onClose() {} })))
  const confirm = () => [...document.querySelectorAll<HTMLButtonElement>('button')].find(button => button.textContent === '确认此片段')!
  await render()
  await React.act(async () => { document.querySelector('video')!.dispatchEvent(new window.Event('loadeddata')); document.querySelector('img')!.dispatchEvent(new window.Event('load')) })
  assert.equal(confirm().disabled, false)
  f.document.nodes.find((node: any) => node.id === 'video1').trimEndMs = 1500
  await render()
  assert.equal(confirm().disabled, true)
  await React.act(async () => confirm().click())
  assert.equal(calls.length, 0)
})
