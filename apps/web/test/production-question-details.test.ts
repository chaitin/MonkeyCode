import assert from 'node:assert/strict'
import test from 'node:test'
import * as React from 'react'
import { createMarkdownDom } from './helpers/markdown-dom.ts'
import { createSourceLoader } from './helpers/load-source.ts'

async function setup(t: { after(fn: () => Promise<void>): void }, kind: 'image_review' | 'payment' = 'image_review') {
  const dom = createMarkdownDom()
  const { createRoot } = await import('react-dom/client')
  const questions = [{ header: kind === 'image_review' ? '角色图确认' : '生成内容', question: '确认当前具体素材？', multiSelect: false, options: [{ label: '确认采用并继续', description: '明确确认' }, { label: '需要修改', description: '保留原图' }] }]
  const image: any = { id: 'image', type: 'image', title: '阿橘角色图', source: 'assets/images/actual-role.png', x: 0, y: 0, width: 225, height: 400, zIndex: 0 }
  const root: any = { id: 'root', type: 'text', production: { confirmation: { id: 'q', kind, questions, jobIds: ['character'] }, jobs: [{ id: 'character', nodeId: 'image', title: '阿橘角色图', media: { kind: 'image', model: 'image-model', prompt: '四肢连接正常，保持角色身份', parameters: { aspect_ratio: '9:16', quality: '2K', count: 1 } } }] } }
  const state: any = { documents: { s: { nodes: [root, image] } } }, paths: string[] = [], readiness: boolean[] = []
  const loader = createSourceLoader({ '@/entities/design-canvas/store': { useDesignCanvas: (select: (value: any) => any) => select(state) }, './MediaProjectVisuals': { useWorkspaceMediaUrl: (_session: string, path: string) => { paths.push(path); return `http://localhost.test/${path}` } } })
  const { ProductionQuestionDetails } = loader.load(loader.source('features/design-canvas/ProductionQuestionDetails.tsx'))
  const container = document.createElement('div'); document.body.append(container)
  const mount = createRoot(container), onReviewReady = (ready: boolean) => readiness.push(ready)
  const render = async () => { await React.act(async () => mount.render(React.createElement(ProductionQuestionDetails, { sessionId: 's', designPath: '.monkeyai/design/canvas', questions, onReviewReady }))) }
  t.after(async () => { await React.act(async () => mount.unmount()); container.remove(); dom.close() })
  await render()
  return { container, root, image, render, paths, readiness }
}

test('character questions display the actual canvas source and cannot confirm before all image loads succeed', async t => {
  const f = await setup(t)
  const img = f.container.querySelector('img')!
  assert.ok(img)
  assert.equal(img.alt, '阿橘角色图')
  assert.equal(f.paths[0], '.monkeyai/design/canvas/assets/images/actual-role.png')
  assert.equal(f.readiness.at(-1), false)
  await React.act(async () => img.dispatchEvent(new window.Event('load')))
  assert.equal(f.readiness.at(-1), true)
  await React.act(async () => img.dispatchEvent(new window.Event('error')))
  assert.equal(f.readiness.at(-1), false)
  assert.match(f.container.querySelector('[role="alert"]')?.textContent ?? '', /实际图片读取失败/)
})

test('changing the image source invalidates visible review readiness instead of reusing the old loaded preview', async t => {
  const f = await setup(t)
  await React.act(async () => f.container.querySelector('img')!.dispatchEvent(new window.Event('load')))
  assert.equal(f.readiness.at(-1), true)
  f.image.source = 'assets/images/revised-role.png'
  await f.render()
  assert.equal(f.readiness.at(-1), false)
  assert.ok(f.paths.at(-1)?.endsWith('/revised-role.png'))
})

test('native paid questions preserve concrete prompts, parameters and reference details without a separate workspace', async t => {
  const f = await setup(t, 'payment')
  assert.equal(f.container.querySelectorAll('details').length, 1)
  assert.match(f.container.textContent ?? '', /四肢连接正常/)
  assert.match(f.container.textContent ?? '', /9:16/)
  assert.equal(f.container.querySelector('img'), null)
  assert.equal(f.readiness.at(-1), true)
  assert.equal(f.container.querySelector('.canvas-production'), null)
  assert.equal(f.container.querySelector('details')!.open, false)
  assert.equal(f.container.querySelector('summary')!.textContent, '阿橘角色图 · 图片')
  assert.doesNotMatch(f.container.querySelector('summary')!.textContent!, /image-model/)
  assert.match(f.container.querySelector('pre')!.textContent!, /image-model/, '模型ID仍保留在折叠详情，不能为简洁丢失真实参数')
})

test('native question UI blocks only image adoption while loading, permits refusal, and retains errors for retry', async t => {
  const dom = createMarkdownDom()
  Object.defineProperty(window, 'PointerEvent', { configurable: true, value: class extends window.MouseEvent { pointerType = 'mouse'; pointerId = 1; isPrimary = true } })
  const { createRoot } = await import('react-dom/client')
  let ready = false, fail = true, saves = 0
  const Review = ({ onReviewReady }: { onReviewReady(ready: boolean): void }) => { React.useLayoutEffect(() => { onReviewReady(ready) }, [ready, onReviewReady]); return React.createElement('p', null, '真实图片') }
  const loader = createSourceLoader({
    '@/entities/tool-call/store': { useToolCalls: Object.assign(() => ({}), { getState: () => ({}) }) },
    '@/features/sessions/store': { useSessions: Object.assign(() => ({}), { getState: () => ({}) }) },
    './store': { useSessions: Object.assign(() => ({}), { getState: () => ({}) }) },
    './AssistantMessage': { AssistantMessage: () => null },
    '@/entities/tool-call/ToolDetails': { ToolDetails: () => null },
    '@/services/acp': { connect: async () => ({}), setHandlers: () => {} },
    '@hugeicons/react': { HugeiconsIcon: () => null }, '@hugeicons/core-free-icons': {},
  })
  const { QuestionCard } = loader.load(loader.source('features/sessions/InteractionCards.tsx'))
  const ask = { requestId: 'q', questions: [{ header: '角色图确认', question: '看过实际图片后是否采用？', multiSelect: false, options: [{ label: '确认采用并继续', description: '真实确认' }, { label: '需要修改', description: '不继续视频' }] }], resolve: () => {} }
  const container = document.createElement('div'); document.body.append(container)
  const mount = createRoot(container)
  const onSubmit = async () => { saves++; if (fail) throw new Error('保存失败，确认未落盘') }
  const render = () => React.act(async () => mount.render(React.createElement(QuestionCard, { ask, renderQuestionDetails: (onReviewReady: (ready: boolean) => void) => React.createElement(Review, { onReviewReady }), onSubmit, onSkip: () => {} })))
  t.after(async () => { await React.act(async () => mount.unmount()); container.remove(); dom.close() })
  await render()
  const actions = () => container.querySelector('[data-interaction="question"]')!.lastElementChild!.querySelectorAll<HTMLButtonElement>('button')
  await React.act(async () => (container.querySelectorAll('[role="radio"]')[0] as HTMLButtonElement).click())
  assert.equal(actions()[0]!.disabled, true, '实际图片未加载，不能确认采用')
  await React.act(async () => (container.querySelectorAll('[role="radio"]')[1] as HTMLButtonElement).click())
  assert.equal(actions()[0]!.disabled, false, '看不到图片仍可拒绝或要求修改')
  await React.act(async () => (container.querySelectorAll('[role="radio"]')[0] as HTMLButtonElement).click())
  ready = true; await render()
  assert.equal(actions()[0]!.disabled, false)
  await React.act(async () => actions()[0]!.click())
  assert.match(container.querySelector('[role="alert"]')?.textContent ?? '', /确认未落盘/)
  assert.equal(saves, 1)
  fail = false
  await React.act(async () => actions()[0]!.click())
  assert.equal(saves, 2)
  assert.equal(container.querySelector('[role="alert"]'), null)
})
