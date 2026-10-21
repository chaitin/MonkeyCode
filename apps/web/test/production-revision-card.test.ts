import assert from 'node:assert/strict'
import test from 'node:test'
import * as React from 'react'
import { createMarkdownDom } from './helpers/markdown-dom.ts'
import { createSourceLoader } from './helpers/load-source.ts'
import { createInteractions } from '../src/features/sessions/interactions.ts'
import type { SessionView } from '../src/features/sessions/types'

function revisionDocument() {
  const question = { header: '片段修订', question: '修改本段，保留其他片段；只登记版本，不授权生成。', multiSelect: false, options: [{ label: '确认修订方案', description: '仅创建版本' }, { label: '需要调整方案', description: '不生成' }, { label: '暂不修改', description: '保留当前版本' }] }
  const confirmation = { id: 'revision', kind: 'segment_revision', revision: 1, questions: [question], jobIds: ['v1'], revisionFrames: [], revisionPlan: { targetJobId: 'v1', instructions: '换低机位，不改变动作对白与镜长', first: { kind: 'new_image', prompt: '低机位开场，之后单独授权' }, last: { kind: 'none' }, durationSeconds: 4, settings: { modelId: 'video-model', mode: 'image_to_video', aspectRatio: '4:3', resolution: '720p' } } }
  const root = { id: 'root', type: 'text', content: '剧本', production: { version: 2, id: 'operation', source: { nodeId: 'origin', content: 'source' }, revision: 1, kind: 'video', sealed: true, confirmation, jobs: [{ id: 'v1', nodeId: 'one', kind: 'video', title: '第一段' }] } }
  const document = { id: 'canvas', schemaVersion: 1, title: '制作', createdAt: 1, updatedAt: 1, nodes: [root] }
  return { document, root, confirmation, question }
}

async function setup(t: { after(fn: () => Promise<void>): void }) {
  const dom = createMarkdownDom(), { createRoot } = await import('react-dom/client')
  const fixture = revisionDocument(), state: any = { documents: { s: fixture.document } }
  const useDesignCanvas = Object.assign((select: (state: any) => unknown) => select(state), { getState: () => ({ cacheProductionRevisionFrames() {}, releaseProductionRevisionFrames() {} }) })
  const loader = createSourceLoader({ '@/entities/design-canvas/store': { useDesignCanvas }, './MediaProjectVisuals': { useWorkspaceMediaUrl: () => undefined }, '@/entities/tool-call/ToolDetails': { ToolDetails: () => null }, '@hugeicons/react': { HugeiconsIcon: () => null }, '@hugeicons/core-free-icons': {} })
  const { DesignProductionQuestion } = loader.load(loader.source('pages/DesignProductionQuestion.tsx'))
  const { ProductionQuestionDetails } = loader.load(loader.source('features/design-canvas/ProductionQuestionDetails.tsx'))
  const container = document.createElement('div'); document.body.append(container)
  const mount = createRoot(container), answers: unknown[] = []
  let cancelled = 0
  const props = { sessionId: 's', designPath: '.monkeyai/design/canvas', ask: { requestId: 'request', questions: [fixture.question], resolve() {}, loading: false, error: undefined as string | undefined }, onSubmit: async (value: unknown) => { answers.push(value) }, onSkip() { cancelled++ } }
  const render = () => React.act(async () => mount.render(React.createElement(DesignProductionQuestion, props)))
  const button = (label: string) => [...container.querySelectorAll<HTMLButtonElement>('button')].find(node => node.textContent === label)!
  t.after(async () => { await React.act(async () => mount.unmount()); container.remove(); dom.close() })
  return { ...fixture, state, props, answers, container, mount, render, button, cancelled: () => cancelled, ProductionQuestionDetails }
}

test('ordinary questions, loading and preparation errors stay in QuestionCard without exposing a revision action', async t => {
  const f = await setup(t)
  f.props.ask.loading = true
  await f.render()
  assert.ok(f.container.querySelector('[data-interaction="question"]'))
  assert.equal(f.container.querySelector('[data-interaction="production-revision"]'), null)
  assert.equal(f.button('确认修订方案'), undefined)
  f.props.ask.loading = false; f.props.ask.error = '来源尚未核定'
  await f.render()
  assert.equal(f.container.querySelector('[data-interaction="production-revision"]'), null)
  f.props.ask.error = undefined
  await f.render()
  assert.ok(f.container.querySelector('[data-interaction="production-revision"]'))
  await React.act(async () => f.button('取消').click())
  assert.equal(f.cancelled(), 1)
  assert.deepEqual(f.answers, [])
})

test('the question title alone cannot route ordinary questions or ambiguous roots into the revision card', async t => {
  const f = await setup(t)
  f.state.documents.s.nodes = []
  await f.render()
  assert.ok(f.container.querySelector('[data-interaction="question"]'))
  assert.equal(f.container.querySelector('[data-interaction="production-revision"]'), null)
  f.state.documents.s.nodes = [f.root, { ...f.root, id: 'duplicate' }]
  await f.render()
  assert.equal(f.container.querySelector('[data-interaction="production-revision"]'), null)
  f.state.documents.s.nodes = [f.root]
  f.props.ask.questions = [{ ...f.question, question: '改写的另一份问题' }]
  await f.render()
  assert.equal(f.container.querySelector('[data-interaction="production-revision"]'), null)
})

test('bound revision cards remain invalidated when the confirmation is deleted or reissued and cannot fall back to a question', async t => {
  const f = await setup(t)
  await f.render()
  assert.equal(f.button('确认修订方案').disabled, false, '新图片尚未生成不是假预览，确认仅登记方案')
  f.confirmation.id = 'reissued'
  await f.render()
  assert.ok(f.container.querySelector('[data-interaction="production-revision"]'))
  assert.equal(f.container.querySelector('[data-interaction="question"]'), null)
  assert.match(f.container.querySelector('[role="alert"]')!.textContent!, /修订方案已失效/)
  assert.equal(f.button('确认修订方案').disabled, true)
  assert.equal(f.button('需要调整方案').disabled, true)
  delete (f.root.production as any).confirmation
  await f.render()
  assert.equal(f.container.querySelector('[data-interaction="question"]'), null)
  await React.act(async () => f.button('取消').click())
  assert.equal(f.cancelled(), 1)
  assert.deepEqual(f.answers, [])
})

test('direct adjustment and refusal preserve Host answers without requiring frame preview readiness', async t => {
  const f = await setup(t)
  f.confirmation.revisionPlan.first = { kind: 'image', nodeId: 'missing' } as any
  await f.render()
  assert.equal(f.button('确认修订方案').disabled, true)
  await React.act(async () => f.button('需要调整方案').click())
  await React.act(async () => f.button('暂不修改').click())
  assert.deepEqual(f.answers, ['需要调整方案', '暂不修改'].map(label => [{ header: f.question.header, question: f.question.question, selected: [label] }]))
  assert.equal(f.container.querySelector('[role="radio"]'), null)
})

test('standalone actions deduplicate clicks, retain failed answers for retry and disable invalidated confirmations', async t => {
  const f = await setup(t)
  let saves = 0, release!: () => void, fail = true
  f.props.onSubmit = async value => { saves++; f.answers.push(value); await new Promise<void>(resolve => { release = resolve }); if (fail) throw new Error('确认未落盘') }
  await f.render()
  await React.act(async () => { f.button('确认修订方案').click(); f.button('确认修订方案').click() })
  assert.equal(saves, 1)
  assert.equal(f.button('取消').disabled, true)
  await React.act(async () => release())
  assert.match(f.container.querySelector('[role="alert"]')!.textContent!, /确认未落盘/)
  assert.ok(f.button('重试提交'))
  assert.equal(f.button('需要调整方案'), undefined, '结果未确认时不能改答另一份授权')
  fail = false
  await React.act(async () => f.button('重试提交').click())
  await React.act(async () => release())
  assert.equal(saves, 2)
  assert.deepEqual(f.answers[0], f.answers[1])
  assert.equal(f.container.querySelector('[role="alert"]'), null)
  f.props.onSubmit = async () => { throw Object.assign(new Error('素材已变化'), { code: 'production_confirmation_changed' }) }
  await f.render()
  await React.act(async () => f.button('确认修订方案').click())
  assert.equal(f.button('确认修订方案').disabled, true)
  assert.equal(f.button('重试提交'), undefined)
  assert.equal(f.button('取消').disabled, false)
})

test('generic question attachments never embed revision plans or mark them ready for approval', async t => {
  const f = await setup(t), ready: boolean[] = []
  await React.act(async () => f.mount.render(React.createElement(f.ProductionQuestionDetails, { sessionId: 's', designPath: '.monkeyai/design/canvas', questions: [f.question], onReviewReady: (value: boolean) => ready.push(value) })))
  assert.equal(f.container.querySelector('[data-production-revision]'), null)
  assert.equal(ready.at(-1), false)
})

test('a persisted revision with a lost reply retries the original answer without a second Host mutation', async t => {
  const dom = createMarkdownDom(), { createRoot } = await import('react-dom/client')
  const fixture = revisionDocument(), calls: string[] = []
  let document: any = fixture.document
  const storeLoader = createSourceLoader({ '@/services/design': { designCall: async (tool: string) => {
    calls.push(tool)
    if (tool === 'canvas_production') {
      document = structuredClone(document)
      document.nodes[0].production.revision++
      delete document.nodes[0].production.confirmation
    }
    return { document: structuredClone(document) }
  }, DESIGN_MEDIA_TIMEOUT_MS: 600_000 } })
  const { useDesignCanvas } = storeLoader.load(storeLoader.source('entities/design-canvas/store.ts')) as typeof import('../src/entities/design-canvas/store')
  useDesignCanvas.getState().reset()
  const loader = createSourceLoader({ '@/entities/design-canvas/store': { useDesignCanvas }, './MediaProjectVisuals': { useWorkspaceMediaUrl: () => undefined }, '@/entities/tool-call/ToolDetails': { ToolDetails: () => null }, '@hugeicons/react': { HugeiconsIcon: () => null }, '@hugeicons/core-free-icons': {} })
  const { DesignProductionQuestion } = loader.load(loader.source('pages/DesignProductionQuestion.tsx'))
  const views: Record<string, SessionView> = {}, replies: any[] = []
  const interactions = createInteractions({ views: () => views, ensureView: id => { views[id] ??= { id, ask: null, question: null } as SessionView }, patchView: (id, update) => { views[id] = update(views[id]) }, setStatus() {}, syncRequest() {}, nextId: () => 'q', prepareQuestionAnswer: request => useDesignCanvas.getState().prepareProductionQuestion(request.sessionId, request.questions), submitAnswer: async request => { replies.push(request); if (replies.length === 1) throw new Error('回答回执丢失') } })
  const response = interactions.onQuestion({ sessionId: 's', requestId: 'q', questions: [fixture.question], _meta: { answerMethod: '_monkeyai/session/interaction/answer', requestId: 'q', interactionVersion: 'v1' } })
  const container = window.document.createElement('div'); window.document.body.append(container)
  const mount = createRoot(container)
  t.after(async () => { await React.act(async () => mount.unmount()); interactions.cancelAll('s', true); useDesignCanvas.getState().reset(); container.remove(); dom.close() })
  await React.act(async () => { await new Promise(resolve => setImmediate(resolve)) })
  const render = () => React.act(async () => mount.render(React.createElement(DesignProductionQuestion, { sessionId: 's', designPath: '.monkeyai/design/canvas', ask: views.s.question!, onSubmit: (answers: any) => interactions.answerQuestion('s', answers), onSkip: () => interactions.dismissQuestion('s') })))
  await render()
  await React.act(async () => [...container.querySelectorAll<HTMLButtonElement>('button')].find(button => button.textContent === '确认修订方案')!.click())
  assert.equal(calls.filter(tool => tool === 'canvas_production').length, 1)
  assert.ok(views.s.question, '仅保存成功不能提前关闭待回传的卡片')
  assert.equal(views.s.question.answerSaved, true)
  await render()
  assert.match(container.querySelector('[role="alert"]')!.textContent!, /回答回执丢失/)
  assert.equal([...container.querySelectorAll<HTMLButtonElement>('button')].find(button => button.textContent === '重试提交')!.disabled, false, '已保存、原确认已消费时仍可只重发回执')
  assert.equal([...container.querySelectorAll<HTMLButtonElement>('button')].find(button => button.textContent === '取消')!.disabled, true, '已落盘的确认不能再取消')
  await React.act(async () => [...container.querySelectorAll<HTMLButtonElement>('button')].find(button => button.textContent === '重试提交')!.click())
  assert.equal(calls.filter(tool => tool === 'canvas_production').length, 1)
  assert.equal(replies.length, 2)
  assert.deepEqual(replies[0], replies[1], '重试必须复用原答案与受理ID')
  assert.equal(views.s.question, null)
  await response
})

for (const label of ['确认修订方案', '需要调整方案', '暂不修改']) test(`an uncommitted ${label} retry revalidates the confirmation and requires preview readiness only for approval`, async t => {
  const dom = createMarkdownDom(), { createRoot } = await import('react-dom/client')
  const fixture = revisionDocument()
  fixture.confirmation.revisionPlan.first = { kind: 'image', nodeId: 'reference' } as any
  let document: any = { ...fixture.document, nodes: [...fixture.document.nodes, { id: 'reference', type: 'image', title: '指定参考图', source: 'assets/images/original.png' }] }, writes = 0
  const storeLoader = createSourceLoader({ '@/services/design': { designCall: async (tool: string) => {
    if (tool === 'canvas_production') {
      writes++
      if (writes === 1) throw new Error('暂时不可用，尚未保存')
      document = structuredClone(document)
      document.nodes[0].production.revision++
      delete document.nodes[0].production.confirmation
    }
    return { document: structuredClone(document) }
  }, DESIGN_MEDIA_TIMEOUT_MS: 600_000 } })
  const { useDesignCanvas } = storeLoader.load(storeLoader.source('entities/design-canvas/store.ts')) as typeof import('../src/entities/design-canvas/store')
  useDesignCanvas.getState().reset()
  const loader = createSourceLoader({ '@/entities/design-canvas/store': { useDesignCanvas }, './MediaProjectVisuals': { useWorkspaceMediaUrl: (_id: string, path: string) => `http://localhost.test/${path}` }, '@/entities/tool-call/ToolDetails': { ToolDetails: () => null }, '@hugeicons/react': { HugeiconsIcon: () => null }, '@hugeicons/core-free-icons': {} })
  const { DesignProductionQuestion } = loader.load(loader.source('pages/DesignProductionQuestion.tsx'))
  const views: Record<string, SessionView> = {}
  const interactions = createInteractions({ views: () => views, ensureView: id => { views[id] ??= { id, ask: null, question: null } as SessionView }, patchView: (id, update) => { views[id] = update(views[id]) }, setStatus() {}, syncRequest() {}, nextId: () => 'q', prepareQuestionAnswer: request => useDesignCanvas.getState().prepareProductionQuestion(request.sessionId, request.questions) })
  const response = interactions.onQuestion({ sessionId: 's', requestId: 'q', questions: [fixture.question] })
  const container = window.document.createElement('div'); window.document.body.append(container)
  const mount = createRoot(container)
  t.after(async () => { await React.act(async () => mount.unmount()); interactions.cancelAll('s', true); useDesignCanvas.getState().reset(); container.remove(); dom.close() })
  await React.act(async () => { await new Promise(resolve => setImmediate(resolve)) })
  const render = () => React.act(async () => mount.render(React.createElement(DesignProductionQuestion, { sessionId: 's', designPath: '.monkeyai/design/canvas', ask: views.s.question!, onSubmit: (answers: any) => interactions.answerQuestion('s', answers), onSkip: () => interactions.dismissQuestion('s') })))
  const button = (text: string) => [...container.querySelectorAll<HTMLButtonElement>('button')].find(node => node.textContent === text)!
  await render()
  await React.act(async () => container.querySelector('img')!.dispatchEvent(new window.Event('load')))
  await React.act(async () => button(label).click())
  assert.equal(writes, 1)
  assert.notEqual(views.s.question?.answerSaved, true)
  assert.equal(button('重试提交').disabled, false)
  await React.act(async () => {
    document = structuredClone(document)
    document.nodes[1].source = 'assets/images/replaced.png'
    useDesignCanvas.setState({ documents: { s: structuredClone(document) } })
  })
  assert.match(container.querySelector('img')!.getAttribute('src')!, /replaced.png/)
  assert.equal(button('重试提交').disabled, label === '确认修订方案', '未保存的采用重试不能沿用旧图的就绪状态，调整/拒绝不依赖图片')
  if (label === '确认修订方案') {
    await React.act(async () => button('重试提交').click())
    assert.equal(writes, 1, '新图未加载时不得写入')
  }
  await React.act(async () => {
    document = structuredClone(document)
    document.nodes[0].production.confirmation.id = 'replacement-confirmation'
    useDesignCanvas.setState({ documents: { s: structuredClone(document) } })
  })
  assert.equal(button('重试提交').disabled, true, '未保存时，确认重签应阻止所有旧回答的重试')
  await React.act(async () => button('重试提交').click())
  assert.equal(writes, 1)
  await React.act(async () => {
    document = structuredClone(document)
    document.nodes[0].production.confirmation.id = 'revision'
    useDesignCanvas.setState({ documents: { s: structuredClone(document) } })
  })
  if (label === '确认修订方案') {
    assert.equal(button('重试提交').disabled, true)
    await React.act(async () => container.querySelector('img')!.dispatchEvent(new window.Event('load')))
    assert.equal(button('重试提交').disabled, false)
    await React.act(async () => container.querySelector('img')!.dispatchEvent(new window.Event('error')))
    assert.equal(button('重试提交').disabled, true, '当前图片读取失败同样禁用未保存的采用重试')
    await React.act(async () => container.querySelector('img')!.dispatchEvent(new window.Event('load')))
  }
  assert.equal(button('重试提交').disabled, false)
  await React.act(async () => button('重试提交').click())
  assert.equal(writes, 2)
  assert.equal(views.s.question, null)
  assert.deepEqual(await response, { answers: [{ header: fixture.question.header, question: fixture.question.question, selected: [label] }] })
})
