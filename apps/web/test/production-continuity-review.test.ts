import assert from 'node:assert/strict'
import test from 'node:test'
import * as React from 'react'
import type { CanvasDocument, ProductionJob, TextCanvasNode } from '@monkeyai/protocol'
import { createMarkdownDom } from './helpers/markdown-dom.ts'
import { createSourceLoader } from './helpers/load-source.ts'

async function fixture(t: { after(fn: () => Promise<void>): void }, payment = false) {
  const dom = createMarkdownDom()
  const { createRoot } = await import('react-dom/client')
  const questions = [{ header: payment ? '生成内容' : '画面确认', question: '检查首帧与前镜是否一致？', multiSelect: false, options: [{ label: '确认', description: '采用' }, { label: '修改', description: '暂停' }] }]
  const job = (id: string, kind: ProductionJob['kind']): ProductionJob => ({ id, kind, nodeId: `node-${id}`, title: id, status: 'completed', dependsOn: [] })
  const previous = { ...job('video-01', 'video'), members: [{ shotId: 'shot-01', sourceStartMs: 0, sourceEndMs: 2000 }] }
  const frame = { ...job('frame-02', 'image'), imageRole: 'keyframe' as const }
  const video: ProductionJob = { ...job('video-02', 'video'), members: [{ shotId: 'shot-02', sourceStartMs: 0, sourceEndMs: 1500 }], continuity: { sceneId: 'kitchen', previousVideoJobId: previous.id, boundary: 'cut', startState: { bowl: '蓝碗里是黄豆', cat: '虎斑猫在白猫身后' }, endState: { bowl: '蓝碗里是黄豆', cat: '虎斑猫在白猫身后' }, transitionIn: '承接前镜视线切近景，猫不重新进门', transitionOut: '视线落定后切出，不另起动作' }, media: { kind: 'video', model: 'model', mode: 'image_to_video', prompt: '猫看向碗', parameters: { duration_seconds: 4 }, references: [{ role: 'first_frame', jobId: frame.id }] } }
  const root: TextCanvasNode = { id: 'root', type: 'text', title: '制作', content: '猫', x: 0, y: 0, width: 400, height: 300, zIndex: 0, fontFamily: 'Arial', fontSize: 14, fontWeight: 400, color: '#000', textAlign: 'left', lineHeight: 1.6, letterSpacing: 0, production: { version: 2, id: 'operation', source: { nodeId: 'origin', content: 'source' }, revision: 1, kind: 'video', sealed: true, jobs: [previous, frame, video], confirmation: { id: 'confirmation', revision: 1, fingerprint: 'fingerprint', kind: payment ? 'payment' : 'image_review', jobIds: [payment ? video.id : frame.id], questions } } }
  const document: CanvasDocument = { id: 'canvas', schemaVersion: 1, title: '制作', createdAt: 1, updatedAt: 1, nodes: [root, { id: frame.nodeId, type: 'image', source: 'assets/images/frame.png', x: 0, y: 0, width: 400, height: 300, zIndex: 1 }, { id: previous.nodeId, type: 'video', source: 'assets/videos/previous.mp4', durationMs: 4000, x: 0, y: 0, width: 400, height: 300, zIndex: 2 }] }
  const state = { documents: { s: document } }
  const loader = createSourceLoader({ '@/entities/design-canvas/store': { useDesignCanvas: (selector: (value: typeof state) => unknown) => selector(state) }, './MediaProjectVisuals': { useWorkspaceMediaUrl: (_sessionId: string, path: string) => `/media/${path}` } })
  const { ProductionQuestionDetails } = loader.load(loader.source('features/design-canvas/ProductionQuestionDetails.tsx'))
  const container = window.document.createElement('div'); window.document.body.append(container)
  const reactRoot = createRoot(container)
  const readiness: boolean[] = []
  const onReviewReady = (ready: boolean) => { readiness.push(ready) }
  const render = () => React.act(async () => reactRoot.render(React.createElement(ProductionQuestionDetails, { sessionId: 's', designPath: '.monkeyai/design/canvas', questions, onReviewReady })))
  t.after(async () => { await React.act(async () => reactRoot.unmount()); container.remove(); dom.close() })
  await render()
  return { container, readiness, document, render }
}

test('first-frame review shows actual previous video at the used cut point and the expected visible state', async t => {
  const f = await fixture(t)
  assert.match(f.container.textContent!, /剪辑出点 2 秒/)
  assert.match(f.container.textContent!, /蓝碗里是黄豆/)
  assert.match(f.container.textContent!, /猫不重新进门/)
  const video = f.container.querySelector('video')!
  assert.ok(video.src.endsWith('assets/videos/previous.mp4'))
  await React.act(async () => video.dispatchEvent(new window.Event('loadedmetadata')))
  assert.equal(video.currentTime, 1.9, '展示工程实际出点附近，而不是4秒文件尾部')
  assert.equal(f.readiness.at(-1), false, '新画面确认问题仍等待实际首帧加载')
  await React.act(async () => f.container.querySelector('img')!.dispatchEvent(new window.Event('load')))
  assert.equal(f.readiness.at(-1), true)
  const image = f.document.nodes.find(node => node.type === 'image')!
  if (image.type === 'image') image.source = 'assets/images/replaced.png'
  await f.render()
  assert.equal(f.readiness.at(-1), false, '换图不沿用旧的已加载状态')
})

test('payment details show the exact compiled transition and cut-point prompt, not only the author draft', async t => {
  const f = await fixture(t, true)
  assert.match(f.container.textContent!, /实际剪辑出点：素材第1.5秒/)
  assert.match(f.container.textContent!, /出镜衔接：视线落定后切出/)
  assert.match(f.container.textContent!, /previousVideoJobId/)
})
