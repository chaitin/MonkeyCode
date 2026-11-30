/**
 * [INPUT]: 使用历史媒体工程的连续性记录与桌面中文词表。
 * [OUTPUT]: 验证停用的分段入口保持只读。
 * [POS]: 桌面制作问答交互回归。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
import assert from 'node:assert/strict'
import test, { before } from 'node:test'
import * as React from 'react'
import { productionVideoInput } from '@monkeyai/protocol'
import { createMarkdownDom } from './helpers/markdown-dom.ts'
import { createSourceLoader, initTestI18n } from './helpers/load-source.ts'

before(async () => { await initTestI18n('zh-CN') })

for (const linkage of ['valid', 'missing', 'wrong'] as const) test(`retired segment start stays blocked despite ${linkage} continuity linkage`, async t => {
  const dom = createMarkdownDom(), { createRoot } = await import('react-dom/client')
  const questions = [{ header: '本段起始方式', question: '如何开始？', multiSelect: false, options: [{ label: '按推荐：使用上一段实际尾帧', description: '不额外生图' }, { label: '生成新首帧', description: '生成后确认' }, { label: '暂不决定', description: '暂停' }] }]
  const previous: any = { id: 'previous', nodeId: 'video-node', kind: 'video', dependsOn: [], status: 'completed', members: [{ shotId: 'shot', sourceStartMs: 0, sourceEndMs: 2000 }] }
  const current: any = { id: 'current', nodeId: 'current-node', kind: 'video', dependsOn: [], status: 'pending', continuity: { sceneId: 'room', boundary: 'action', previousVideoJobId: previous.id, startState: { cat: '猫已拿起蓝碗' }, endState: { cat: '猫走向门口' }, transitionIn: '接着向门口走，不重演拿碗', transitionOut: '保持手持蓝碗' } }
  if (linkage === 'missing') delete current.continuity.previousVideoJobId
  if (linkage === 'wrong') current.continuity.previousVideoJobId = current.id
  const root: any = { id: 'root', type: 'text', production: { version: 2, id: 'operation', source: { nodeId: 'origin', content: 'source' }, revision: 0, kind: 'video', sealed: true, selectedVideoJobId: 'current', jobs: [previous, current], confirmation: { id: 'question', kind: 'segment_start', jobIds: [current.id], video: { choices: { previous_tail: ['image_to_video'] } }, questions } } }
  const tail: any = { id: 'actual-tail', type: 'image', source: 'assets/images/actual-tail.png' }
  const nodes: any[] = [root, tail, { id: previous.nodeId, type: 'video', source: 'assets/videos/previous.mp4', durationMs: 4000 }]
  previous.videoReview = { decision: 'accepted', input: productionVideoInput(root.production, previous, nodes), tailFrame: { nodeId: tail.id, source: tail.source, captureMs: 1999 } }
  const state = { documents: { s: { nodes } } }
  const loader = createSourceLoader({ '@/entities/design-canvas/store': { useDesignCanvas: (selector: (value: any) => any) => selector(state) }, './MediaProjectVisuals': { useWorkspaceMediaUrl: (_session: string, path: string) => `asset:${path}` } })
  const { ProductionQuestionDetails } = loader.load(loader.source('features/design-canvas/ProductionQuestionDetails.tsx'))
  const container = document.createElement('div'); document.body.append(container)
  const mount = createRoot(container)
  t.after(async () => { await React.act(async () => mount.unmount()); container.remove(); dom.close() })
  const render = () => React.act(async () => mount.render(React.createElement(ProductionQuestionDetails, { sessionId: 's', designPath: '.monkeyai/design/canvas', questions })))
  await render()
  assert.match(container.querySelector('[role="alert"]')!.textContent!, /旧媒体编排确认已停用/)
  assert.equal(container.querySelector('img, video, button'), null)
  assert.equal(previous.videoReview.tailFrame.source, tail.source, '保留原验收记录但不恢复生成入口')
  tail.source = 'assets/images/replaced-tail.png'
  await render()
  assert.equal(container.querySelector('img'), null, '文件被替换后不能展示成原验收尾帧')
})
