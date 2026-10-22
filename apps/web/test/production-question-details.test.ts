import assert from 'node:assert/strict'
import test from 'node:test'
import * as React from 'react'
import { productionVideoInput } from '@monkeyai/protocol'
import { createMarkdownDom } from './helpers/markdown-dom.ts'
import { createSourceLoader } from './helpers/load-source.ts'
import { createInteractions } from '../src/features/sessions/interactions.ts'
import type { SessionView } from '../src/features/sessions/types'

test('question cards separate headings, preserve line breaks and show only meaningful option descriptions', async t => {
  const dom = createMarkdownDom(), { createRoot } = await import('react-dom/client')
  Object.defineProperty(window, 'PointerEvent', { configurable: true, value: class extends window.MouseEvent { pointerType = 'mouse'; pointerId = 1; isPrimary = true } })
  const loader = createSourceLoader({ '@/entities/tool-call/ToolDetails': { ToolDetails: () => null }, '@hugeicons/react': { HugeiconsIcon: () => null }, '@hugeicons/core-free-icons': {} })
  const { QuestionCard } = loader.load(loader.source('features/sessions/InteractionCards.tsx'))
  const questions = [
    { header: '本段起始方式', question: '「片段一」\n如何开始？\n生成前还会单独确认。', multiSelect: false, options: [{ label: '生成新首帧', description: '先看开场图片，再生成视频。' }, { label: '暂不决定', description: '' }] },
    { header: '输出', question: '需要哪些输出？', multiSelect: true, options: [{ label: '视频', description: '   ' }, { label: '图片', description: '' }] },
  ]
  let submitted: unknown
  const container = document.createElement('div'); document.body.append(container)
  const mount = createRoot(container)
  t.after(async () => { await React.act(async () => mount.unmount()); container.remove(); dom.close() })
  await React.act(async () => mount.render(React.createElement(QuestionCard, { ask: { requestId: 'readable', questions, resolve() {} }, onSubmit: (answers: unknown) => { submitted = answers }, onSkip() {} })))
  const body = [...container.querySelectorAll('p')].find(node => node.textContent === '如何开始？\n生成前还会单独确认。')!
  assert.equal([...container.querySelectorAll('p')].some(node => node.textContent === '本段起始方式 · 片段一'), true, '独立成行的对象名并入说明，不与主问题抢层级')
  assert.ok(body.classList.contains('whitespace-pre-wrap'), '题干的换行不能被浏览器合并成一团')
  assert.ok(body.classList.contains('break-words'), '窄栏允许长题干换行')
  assert.ok(body.parentElement!.classList.contains('flex-col'), '标题和题干不能挤在同一行')
  const labels = [...container.querySelectorAll('label')]
  assert.ok(labels.every(label => label.classList.contains('rounded-md') && label.classList.contains('border')), '单选与多选均有独立的选项点击区域')
  assert.equal(container.querySelectorAll('label .text-muted-foreground').length, 1, '空白说明不占行，只展示真正有用的差异说明')
  await React.act(async () => (container.querySelectorAll('[role="radio"]')[0] as HTMLButtonElement).click())
  await React.act(async () => (container.querySelectorAll('[role="checkbox"]')[0] as HTMLButtonElement).click())
  const submit = [...container.querySelectorAll<HTMLButtonElement>('button')].find(button => button.textContent === 'question.submit')!
  await React.act(async () => submit.click())
  assert.deepEqual(submitted, questions.map((question, i) => ({ header: question.header, question: question.question, selected: [question.options[0]!.label] })), '展示优化不能改写可信回答')
})

test('segment start lists canvas images instead of repeating each image as a text card', async t => {
  const dom = createMarkdownDom(), { createRoot } = await import('react-dom/client')
  Object.defineProperty(window, 'PointerEvent', { configurable: true, value: class extends window.MouseEvent { pointerType = 'mouse'; pointerId = 1; isPrimary = true } })
  const image = (id: string, title: string) => ({ label: `使用已有图片：${title}（${id}）`, description: `图片 ID：${id}；来源：assets/images/${id}.png选择即确认生成：首帧。` })
  const start = { header: '本段起始方式', question: '如何开始？', multiSelect: false, options: [{ label: '生成新首帧', description: '先看开场图片。' }, image('cat', '橘猫'), image('dog', '黑狗'), image('bird', '白鸟'), { label: '暂不决定', description: '先不选。' }] }
  const ratio = { header: '画面比例', question: '使用哪档比例？', multiSelect: false, options: [{ label: '16:9', description: '横屏' }, { label: '9:16', description: '竖屏' }] }
  const state = { documents: { s: { nodes: [{ id: 'cat', type: 'image', title: '橘猫', source: 'assets/images/cat.png', empty: false }, { id: 'dog', type: 'image', title: '黑狗', source: 'assets/images/dog.png', empty: false }, { id: 'bird', type: 'image', title: '', source: 'assets/images/bird.png', empty: false }] } } }
  const useDesignCanvas = (select: (value: typeof state) => unknown) => select(state)
  const loader = createSourceLoader({ '@/entities/design-canvas/store': { useDesignCanvas }, './MediaProjectVisuals': { useWorkspaceMediaUrl: (_id: string, path?: string) => path ? `http://localhost.test/${path}` : undefined }, '@/entities/tool-call/ToolDetails': { ToolDetails: () => null }, '@hugeicons/react': { HugeiconsIcon: () => null }, '@hugeicons/core-free-icons': {} })
  const { DesignProductionQuestion } = loader.load(loader.source('pages/DesignProductionQuestion.tsx'))
  let submitted: unknown
  const container = document.createElement('div'); document.body.append(container)
  const mount = createRoot(container)
  t.after(async () => { await React.act(async () => mount.unmount()); container.remove(); dom.close() })
  await React.act(async () => mount.render(React.createElement(DesignProductionQuestion, { sessionId: 's', designPath: '.monkeyai/design/canvas', ask: { requestId: 'start', questions: [start, ratio], resolve() {} }, onSubmit: async (value: unknown) => { submitted = value }, onSkip() {} })))
  const list = container.querySelector('[data-canvas-image-list]')
  assert.ok(list, '画布图片应收成列表')
  assert.equal(list!.querySelectorAll('[role="radio"]').length, 3)
  assert.deepEqual([...list!.querySelectorAll('img')].map(image => image.getAttribute('src')), ['http://localhost.test/.monkeyai/design/canvas/assets/images/cat.png', 'http://localhost.test/.monkeyai/design/canvas/assets/images/dog.png', 'http://localhost.test/.monkeyai/design/canvas/assets/images/bird.png'])
  assert.equal(list!.textContent?.includes('图片 ID'), false, '列表不重复铺文件路径和图片 ID')
  assert.equal(container.textContent?.match(/选择即确认生成：首帧。/g)?.length, 1, '相同授权说明只出现一次')
  assert.equal([...list!.querySelectorAll('span')].some(span => span.textContent === '白鸟'), true, '无标题时用选项里的名称，不把节点 ID 当标题')
  assert.ok([...container.querySelectorAll('label')].some(label => label.textContent?.includes('暂不决定') && !list!.contains(label)))
  assert.equal(container.querySelectorAll('[data-canvas-image-list]').length, 1, '普通比例题不收成图片列表')
  const cat = [...list!.querySelectorAll<HTMLButtonElement>('[role="radio"]')].find(radio => radio.getAttribute('aria-label') === '使用已有图片：橘猫（cat）')!
  await React.act(async () => cat.click())
  const ratioRadio = [...container.querySelectorAll<HTMLElement>('[role="radio"]')].find(radio => !list!.contains(radio) && radio.closest('label')?.textContent?.includes('9:16'))!
  await React.act(async () => ratioRadio.click())
  const submit = [...container.querySelectorAll<HTMLButtonElement>('button')].find(button => button.textContent === 'question.submit')!
  await React.act(async () => submit.click())
  assert.deepEqual(submitted, [
    { header: start.header, question: start.question, selected: ['使用已有图片：橘猫（cat）'] },
    { header: ratio.header, question: ratio.question, selected: ['9:16'] },
  ])
})

test('video ratio question renders every model option and submits a choice beyond the fourth unchanged', async t => {
  const dom = createMarkdownDom(), { createRoot } = await import('react-dom/client')
  Object.defineProperty(window, 'PointerEvent', { configurable: true, value: class extends window.MouseEvent { pointerType = 'mouse'; pointerId = 1; isPrimary = true } })
  const loader = createSourceLoader({ '@/entities/tool-call/ToolDetails': { ToolDetails: () => null }, '@hugeicons/react': { HugeiconsIcon: () => null }, '@hugeicons/core-free-icons': {} })
  const { QuestionCard } = loader.load(loader.source('features/sessions/InteractionCards.tsx'))
  const ratios = ['21:9', '16:9', '4:3', '1:1', '3:4', '9:16', 'adaptive', '5:4']
  const question = { header: '画面比例', question: '视频采用哪种画面比例？', multiSelect: false, options: ratios.map(label => ({ label, description: '' })) }
  let submitted: unknown
  const container = document.createElement('div'); document.body.append(container)
  const mount = createRoot(container)
  t.after(async () => { await React.act(async () => mount.unmount()); container.remove(); dom.close() })
  await React.act(async () => mount.render(React.createElement(QuestionCard, { ask: { requestId: 'video-ratios', questions: [question], resolve() {} }, onSubmit: (answers: unknown) => { submitted = answers }, onSkip() {} })))
  const radios = [...container.querySelectorAll<HTMLButtonElement>('[role="radio"]')]
  assert.deepEqual(radios.slice(0, ratios.length).map(radio => radio.closest('label')!.textContent!.trim()), ratios)
  assert.equal(radios.length, ratios.length + 1, '全部模型选项之外才是自由输入')
  await React.act(async () => radios[5]!.click())
  const submit = [...container.querySelectorAll<HTMLButtonElement>('button')].find(button => button.textContent === 'question.submit')!
  await React.act(async () => submit.click())
  assert.deepEqual(submitted, [{ header: question.header, question: question.question, selected: ['9:16'] }])
})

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

test('original-frame revision preview uses the submitted source rather than the replacement predecessor tail', async t => {
  const dom = createMarkdownDom(), { createRoot } = await import('react-dom/client')
  const oldImage: any = { id: 'tail-old', type: 'image', source: 'assets/images/old.png', title: '原请求首帧' }
  const newImage: any = { id: 'tail-new', type: 'image', source: 'assets/images/new.png', title: '前段新版尾帧' }
  const target: any = { id: 'v2', kind: 'video', nodeId: 'kept', title: '保留的第二段', media: { kind: 'video', references: [{ role: 'first_frame', tailOfJobId: 'v1' }] }, referenceSources: { [oldImage.id]: oldImage.source }, submitted: { kind: 'video', references: [{ role: 'first_frame', source_path: `.monkeyai/design/canvas/${oldImage.source}` }] } }
  const confirmation: any = { id: 'original', kind: 'segment_revision', revisionFrames: [], jobIds: ['v2'], revisionPlan: { targetJobId: 'v2', instructions: '保留原首帧改机位', first: { kind: 'original' }, last: { kind: 'none' }, durationSeconds: 4, settings: { modelId: 'video', mode: 'image_to_video', aspectRatio: '4:3', resolution: '720p' } } }
  const previous: any = { id: 'v1', nodeId: 'previous-new', kind: 'video', status: 'completed', members: [{ shotId: 's1', sourceStartMs: 0, sourceEndMs: 2000 }] }
  const root: any = { id: 'root', type: 'text', production: { confirmation, jobs: [previous, target] } }
  const documentOf: any = { id: 'canvas', nodes: [root, oldImage, newImage, { id: previous.nodeId, type: 'video', source: 'assets/videos/new.mp4', durationMs: 4000 }] }, ready: boolean[] = []
  previous.videoReview = { input: productionVideoInput(root.production, previous, documentOf.nodes), decision: 'accepted', tailFrame: { nodeId: newImage.id, source: newImage.source, captureMs: 1999 } }
  const loader = createSourceLoader({ '@/entities/design-canvas/store': { useDesignCanvas: { getState: () => ({ cacheProductionRevisionFrames() {}, releaseProductionRevisionFrames() {} }) } }, './MediaProjectVisuals': { useWorkspaceMediaUrl: (_session: string, path: string) => `http://localhost.test/${path}` } })
  const { ProductionRevisionDetails } = loader.load(loader.source('features/design-canvas/ProductionRevisionDetails.tsx'))
  const container = document.createElement('div'); document.body.append(container)
  const mount = createRoot(container), onReady = (value: boolean) => ready.push(value)
  const render = async () => React.act(async () => mount.render(React.createElement(ProductionRevisionDetails, { sessionId: 's', designPath: '.monkeyai/design/canvas', document: documentOf, root, confirmation, onReady })))
  t.after(async () => { await React.act(async () => mount.unmount()); container.remove(); dom.close() })
  await render()
  assert.match(container.querySelector('img')!.src, /assets\/images\/old\.png$/)
  assert.equal(ready.at(-1), false)
  await React.act(async () => container.querySelector('img')!.dispatchEvent(new window.Event('load')))
  assert.equal(ready.at(-1), true)
  documentOf.nodes = [root, newImage]
  await render()
  assert.equal(container.querySelector('img'), null, '原图不可用时不能用当前前段的新图顶替')
  assert.equal(ready.at(-1), false)
  assert.match(container.querySelector('[role="alert"]')!.textContent!, /参考图片不可用/)
})

test('standalone revision card decodes both actual in-points and blocks approval until the visible captures load', async t => {
  const dom = createMarkdownDom(), { createRoot } = await import('react-dom/client')
  Object.defineProperty(window, 'PointerEvent', { configurable: true, value: class extends window.MouseEvent { pointerType = 'mouse'; pointerId = 1; isPrimary = true } })
  const question = { header: '片段修订', question: '修改第一段，保留第二段？', multiSelect: false, options: [{ label: '确认修订方案', description: '仅创建版本' }, { label: '需要调整方案', description: '不生成' }] }
  const firstInput = { nodeId: 'one', source: 'assets/videos/one.mp4', durationMs: 4000, trimStartMs: 0, trimEndMs: 4000, members: [{ shotId: 's1', sourceStartMs: 250, sourceEndMs: 2250 }], cutMs: 2250 }
  const lastInput = { nodeId: 'two', source: 'assets/videos/two.mp4', durationMs: 4000, trimStartMs: 0, trimEndMs: 4000, members: [{ shotId: 's2', sourceStartMs: 1250, sourceEndMs: 3250 }], cutMs: 3250 }
  const frames = [{ side: 'first', jobId: 'v1', input: firstInput, captureMs: 250 }, { side: 'last', jobId: 'v2', input: lastInput, captureMs: 1250 }]
  const confirmation: any = { id: 'revision', kind: 'segment_revision', revision: 1, questions: [question], jobIds: ['v1'], revisionFrames: frames, revisionPlan: { targetJobId: 'v1', instructions: '换低机位，不改变动作对白与镜长', first: { kind: 'current_start' }, last: { kind: 'next_start' }, durationSeconds: 4, settings: { modelId: 'video-model', mode: 'first_last_to_video', aspectRatio: '4:3', resolution: '720p', endFrameControl: true } } }
  const root: any = { id: 'root', type: 'text', production: { confirmation, jobs: [{ id: 'v1', nodeId: 'one', kind: 'video', title: '第一段' }, { id: 'v2', nodeId: 'two', kind: 'video', title: '第二段' }] } }
  const state = { documents: { s: { nodes: [root] } } }, captures: unknown[] = [], cached: any[] = [], answers: unknown[] = []
  const useDesignCanvas = Object.assign((select: (state: any) => unknown) => select(state), { getState: () => ({ cacheProductionRevisionFrames: (...args: any[]) => cached.push(args), releaseProductionRevisionFrames() {} }) })
  const loader = createSourceLoader({ '@/entities/design-canvas/store': { useDesignCanvas }, './MediaProjectVisuals': { useWorkspaceMediaUrl: (_id: string, path: string) => `http://localhost.test/${path}` }, './production-frame-capture': { captureProductionFrameAt: async (url: string, ms: number) => { captures.push([url, ms]); return `data:image/png;base64,actual-${ms}` } }, '@/entities/tool-call/ToolDetails': { ToolDetails: () => null }, '@hugeicons/react': { HugeiconsIcon: () => null }, '@hugeicons/core-free-icons': {} })
  const { DesignProductionQuestion } = loader.load(loader.source('pages/DesignProductionQuestion.tsx'))
  const container = document.createElement('div'); document.body.append(container)
  const mount = createRoot(container)
  t.after(async () => { await React.act(async () => mount.unmount()); container.remove(); dom.close() })
  const render = () => React.act(async () => mount.render(React.createElement(DesignProductionQuestion, { sessionId: 's', designPath: '.monkeyai/design/canvas', ask: { requestId: 'revision', questions: [question], resolve() {} }, onSubmit: async (value: unknown) => { answers.push(value) }, onSkip() {} })))
  await render()
  assert.ok(container.querySelector('[data-interaction="production-revision"]'))
  assert.equal(container.querySelector('[data-interaction="question"]'), null, '修订方案不再嵌在普通提问卡片里')
  assert.equal(container.querySelector('[role="radio"]'), null, '业务动作直接操作，不先选单选项再点提交')
  assert.match([...container.querySelectorAll('details')].find(details => details.querySelector('summary')?.textContent === '查看完整确认说明')!.textContent!, /修改第一段，保留第二段/)
  assert.deepEqual(captures, [['http://localhost.test/.monkeyai/design/canvas/assets/videos/one.mp4', 250], ['http://localhost.test/.monkeyai/design/canvas/assets/videos/two.mp4', 1250]])
  const submit = () => [...container.querySelectorAll<HTMLButtonElement>('button')].find(button => button.textContent === '确认修订方案')!
  const adjust = () => [...container.querySelectorAll<HTMLButtonElement>('button')].find(button => button.textContent === '需要调整方案')!
  assert.equal(submit().disabled, true)
  assert.equal(adjust().disabled, false, '帧未加载仍可调整或拒绝')
  const images = container.querySelectorAll('img')
  assert.equal(images.length, 2)
  await React.act(async () => images[0]!.dispatchEvent(new window.Event('load')))
  assert.equal(submit().disabled, true)
  await React.act(async () => images[1]!.dispatchEvent(new window.Event('load')))
  assert.equal(submit().disabled, false)
  assert.deepEqual(cached.at(-1), ['s', 'revision', frames.map(frame => ({ frame, data_url: `data:image/png;base64,actual-${frame.captureMs}` }))])
  await React.act(async () => submit().click())
  assert.deepEqual(answers, [[{ header: question.header, question: question.question, selected: ['确认修订方案'] }]])
  confirmation.revisionFrames = frames.map(frame => ({ ...frame, captureMs: frame.captureMs + 100 }))
  await render()
  assert.equal(submit().disabled, true, '精确取帧点变化后必须重新解码并显示，不能沿用旧 ready')
})

test('character questions display the actual canvas source and cannot confirm before all image loads succeed', async t => {
  const f = await setup(t)
  assert.equal(f.container.querySelector('details')!.open, false)
  assert.match(f.container.querySelector('details')!.textContent!, /关节.*左右.*身体比例/)
  assert.match(f.container.querySelector('details')!.textContent!, /不能提前出现镜尾状态/)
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

test('a reordered image review shows the Host choices and actual image, and Need Changes saves before returning to the Agent', async t => {
  const dom = createMarkdownDom(), { createRoot } = await import('react-dom/client')
  Object.defineProperty(window, 'PointerEvent', { configurable: true, value: class extends window.MouseEvent { pointerType = 'mouse'; pointerId = 1; isPrimary = true } })
  const canonical = { header: '画面确认', question: '开场图已生成，是否采用？', multiSelect: false, options: [{ label: '确认采用并继续', description: '采用实际图片' }, { label: '需要修改', description: '保留原图，修改另行确认' }] }
  const image: any = { id: 'image', type: 'image', source: 'assets/images/actual.png', x: 400, y: 0, width: 400, height: 300, zIndex: 1 }
  const note: any = { id: 'root', type: 'text', title: '测试', x: 0, y: 0, width: 400, height: 300, zIndex: 0, content: '剧本', production: { version: 2, id: 'operation', source: { nodeId: 'origin', content: 'source' }, revision: 1, kind: 'video', sealed: true, jobs: [{ id: 'shot', kind: 'storyboard', order: 1 }, { id: 'opening-image', nodeId: 'image', kind: 'image', title: '开场图', status: 'completed' }], confirmation: { id: 'host-review', kind: 'image_review', revision: 1, questions: [canonical], jobIds: ['opening-image'] } } }
  const document: any = { id: 'canvas', schemaVersion: 1, title: '测试', createdAt: 1, updatedAt: 1, nodes: [note, image] }
  const calls: any[] = []
  let release!: () => void
  const gate = new Promise<void>(resolve => { release = resolve })
  const storeLoader = createSourceLoader({ '@/services/design': { designCall: async (tool: string, args: any) => {
    calls.push({ tool, args })
    if (tool === 'canvas_get') { await gate; return { document: structuredClone(document) } }
    const saved = structuredClone(document); saved.nodes[0].production.revision++; delete saved.nodes[0].production.confirmation
    return { document: saved }
  }, DESIGN_MEDIA_TIMEOUT_MS: 600_000 } })
  const { useDesignCanvas } = storeLoader.load(storeLoader.source('entities/design-canvas/store.ts')) as typeof import('../src/entities/design-canvas/store')
  useDesignCanvas.getState().reset()
  const loader = createSourceLoader({ '@/entities/design-canvas/store': { useDesignCanvas }, './MediaProjectVisuals': { useWorkspaceMediaUrl: (_id: string, path: string) => path ? `http://localhost.test/${path}` : undefined }, '@/entities/tool-call/ToolDetails': { ToolDetails: () => null }, '@hugeicons/react': { HugeiconsIcon: () => null }, '@hugeicons/core-free-icons': {} })
  const { QuestionCard } = loader.load(loader.source('features/sessions/InteractionCards.tsx'))
  const { ProductionQuestionDetails } = loader.load(loader.source('features/design-canvas/ProductionQuestionDetails.tsx'))
  const views: Record<string, SessionView> = {}
  const interactions = createInteractions({ views: () => views, ensureView: id => { views[id] ??= { id, ask: null, question: null } as SessionView }, patchView: (id, update) => { views[id] = update(views[id]) }, setStatus() {}, syncRequest() {}, nextId: () => 'q', prepareQuestionAnswer: request => useDesignCanvas.getState().prepareProductionQuestion(request.sessionId, request.questions) })
  const altered = { ...canonical, options: [...canonical.options].reverse().map(option => ({ ...option, description: '改写后的推荐，不能直接授权' })) }
  const pending = interactions.onQuestion({ sessionId: 's', requestId: 'q', questions: [altered] })
  const container = window.document.createElement('div'); window.document.body.append(container)
  const mount = createRoot(container)
  t.after(async () => { await React.act(async () => mount.unmount()); interactions.cancelAll('s', true); useDesignCanvas.getState().reset(); container.remove(); dom.close() })
  const render = () => {
    const ask = views.s.question!
    return React.act(async () => mount.render(React.createElement(QuestionCard, { ask, renderQuestionDetails: (onReviewReady: (ready: boolean) => void) => React.createElement(ProductionQuestionDetails, { sessionId: 's', designPath: '.monkeyai/design/canvas', questions: ask.questions, onReviewReady }), onSubmit: (answers: any) => interactions.answerQuestion('s', answers), onSkip: () => interactions.dismissQuestion('s') })))
  }
  await render()
  assert.equal(container.querySelectorAll('[role="radio"]').length, 0, 'Host原文未加载前不展示可选卡')
  await React.act(async () => { release(); await new Promise(resolve => setImmediate(resolve)) })
  await render()
  assert.deepEqual(views.s.question?.questions, [canonical])
  assert.ok(container.querySelector('img')!.src.endsWith('/assets/images/actual.png'), '真实验收图片不能因选项改写消失')
  const choices = container.querySelectorAll<HTMLButtonElement>('[role="radio"]')
  assert.match(choices[0]!.parentElement!.textContent ?? '', /确认采用并继续/)
  await React.act(async () => choices[1]!.click())
  const submit = [...container.querySelectorAll<HTMLButtonElement>('button')].find(button => button.textContent === 'question.submit')!
  assert.equal(submit.disabled, false, '要求修改无需等尾帧截取成功')
  await React.act(async () => submit.click())
  const response = await pending
  assert.deepEqual(response, { answers: [{ header: canonical.header, question: canonical.question, selected: ['需要修改'] }] })
  assert.equal(calls.at(-1)!.tool, 'canvas_production')
  assert.equal(calls.at(-1)!.args.confirmation_id, 'host-review')
  assert.equal(calls.at(-1)!.args.review_frame, undefined)
  assert.ok(calls.every(call => ['canvas_get', 'canvas_production'].includes(call.tool)), '不提交任何媒体任务')
})

test('a genuinely invalidated review disables answering but keeps cancellation available', async t => {
  const dom = createMarkdownDom(), { createRoot } = await import('react-dom/client')
  Object.defineProperty(window, 'PointerEvent', { configurable: true, value: class extends window.MouseEvent { pointerType = 'mouse'; pointerId = 1; isPrimary = true } })
  const loader = createSourceLoader({ '@/entities/tool-call/ToolDetails': { ToolDetails: () => null }, '@hugeicons/react': { HugeiconsIcon: () => null }, '@hugeicons/core-free-icons': {} })
  const { QuestionCard } = loader.load(loader.source('features/sessions/InteractionCards.tsx'))
  const container = document.createElement('div'); document.body.append(container)
  const mount = createRoot(container)
  let saves = 0, cancelled = 0
  const ask = { requestId: 'q', questions: [{ header: '画面确认', question: '开场图验收？', multiSelect: false, options: [{ label: '确认采用并继续', description: '' }, { label: '需要修改', description: '' }] }], resolve() {} }
  t.after(async () => { await React.act(async () => mount.unmount()); container.remove(); dom.close() })
  await React.act(async () => mount.render(React.createElement(QuestionCard, { ask, onSubmit: async () => { saves++; throw Object.assign(new Error('制作确认已变化，本次回答尚未保存'), { code: 'production_confirmation_changed' }) }, onSkip: () => { cancelled++ } })))
  await React.act(async () => (container.querySelectorAll('[role="radio"]')[1] as HTMLButtonElement).click())
  const submit = [...container.querySelectorAll<HTMLButtonElement>('button')].find(button => button.textContent === 'question.submit')!
  await React.act(async () => submit.click())
  assert.equal(submit.disabled, true)
  await React.act(async () => submit.click())
  assert.equal(saves, 1, '失效后不能循环提交旧答案')
  const skip = [...container.querySelectorAll<HTMLButtonElement>('button')].find(button => button.textContent === 'question.skip')!
  assert.equal(skip.disabled, false)
  await React.act(async () => skip.click())
  assert.equal(cancelled, 1)
})
