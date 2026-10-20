import assert from 'node:assert/strict'
import test from 'node:test'
import * as React from 'react'
import { productionVideoInput, type TextCanvasNode } from '@monkeyai/protocol'
import { createMarkdownDom } from './helpers/markdown-dom.ts'
import { createSourceLoader, fakeTranslation } from './helpers/load-source.ts'

async function setup(t: { after(fn: () => Promise<void>): void }, options: { production?: boolean; running?: boolean; disabled?: boolean; disabledReason?: string; fail?: boolean; mediaStatus?: 'failed' | 'running' | 'completed'; mediaError?: string } = {}) {
  const dom = createMarkdownDom()
  if (!window.PointerEvent) Object.defineProperty(window, 'PointerEvent', { configurable: true, value: window.MouseEvent })
  const { createRoot } = await import('react-dom/client')
  const note: TextCanvasNode = { id: 'root', type: 'text', title: '剧本 · EP001', content: '猫咪找到鱼', x: 0, y: 0, width: 400, height: 300, zIndex: 0, fontFamily: 'Arial', fontSize: 14, fontWeight: 400, color: '#111111', textAlign: 'left', lineHeight: 1.6, letterSpacing: 0, ...(options.production ? { production: { version: 1 as const, revision: 0, stage: 'script' as const, sealed: true, jobs: [{ id: 'script', kind: 'script' as const, title: '剧本', nodeId: 'script-output', status: 'pending' as const, dependsOn: [] }] } } : {}) }
  if (options.mediaStatus) {
    note.production = { version: 1, revision: 1, stage: 'film', sealed: true, videoSettings: { modelId: 'video-model', mode: 'image_to_video', aspectRatio: '16:9', resolution: '720P' }, jobs: [{ id: 'last-video', kind: 'video', title: '最后一镜', nodeId: 'video', status: options.mediaStatus, dependsOn: [], error: options.mediaError }] }
  }
  const prompts: string[] = [], requests: string[] = [], opened: boolean[] = [], mutations: unknown[] = [], productionCalls: any[] = []
  const state: any = {
    documents: { s: { id: 'canvas', schemaVersion: 1, title: '制作', nodes: [note], createdAt: 1, updatedAt: 1 } },
    loading: {}, errors: {}, splitting: {}, processing: {}, generating: {}, selected: { s: { nodeIds: ['root'], focusedNodeId: 'root' } },
    load: async () => {}, apply: async (...args: unknown[]) => { mutations.push(args) }, select: () => {}, undo: async () => {}, redo: async () => {}, changed: () => {}, activityChanged: () => {}, juryChanged: () => {},
  }
  state.production = async (sessionId: string, request: any) => {
    productionCalls.push({ sessionId, ...request })
    if (request.action === 'initialize') {
      note.production ??= { version: 1, revision: 0, stage: 'script', sealed: true, jobs: [{ id: 'script', kind: 'script', title: '剧本', nodeId: 'script-output', status: 'pending', dependsOn: [] }] }
      note.production.stopAfter = 'storyboard'
    } else if (request.action === 'select_segment') {
      note.production!.selectedVideoJobId = request.job_id
      note.production!.revision++
    } else if (request.action === 'advance') {
      assert.equal(request.expected_revision, note.production!.revision)
      note.production!.stage = 'film'
      note.production!.sealed = false
      delete note.production!.stopAfter
      note.production!.revision++
    }
    return state.documents[sessionId]
  }
  if (options.mediaStatus) state.documents.s.nodes.push({ id: 'video', type: 'video', empty: true, x: 500, y: 0, width: 640, height: 360, zIndex: 1 })
  const useDesignCanvas = Object.assign((selector: (value: any) => unknown) => selector(state), { getState: () => state })
  const loader = createSourceLoader({
    'react-i18next': fakeTranslation(),
    '@/entities/tool-call/ToolDetails': { ToolDetails: () => null },
    '@/entities/design-canvas/store': { useDesignCanvas },
    '@/services/acp': { connect: async () => ({ request: async () => ({ kind: 'unavailable' }) }) },
    '@/services/design': { onDesignNotification: () => () => {} },
    '@/features/sessions/store': { useSessions: { getState: () => ({ applyDesign() {}, reloadDesign() {} }) } },
    '@/services/host': { host: { browser: { onResearch: () => () => {}, onBuiltinVisibility: () => () => {}, reportBuiltinVisibility: async () => {} } } },
    '@/features/workspace/BrowserPane': { BrowserPane: ({ surfaceNavigation }: { surfaceNavigation?: React.ReactNode }) => React.createElement('div', { 'data-browser': true }, surfaceNavigation, '浏览器内容') },
    './ProductionSegmentReviewDialog': { ProductionSegmentReviewDialog: ({ job }: any) => React.createElement('div', { 'data-review-job': job.id }, '实际视频验收预览') },
    './DesignBrowserSurface': { DesignBrowserSurface: () => null }, './CanvasNavigation': { CanvasNavigation: () => null }, './CanvasHelpMenu': { CanvasHelpMenu: () => null },
    './HtmlElementEditor': { HtmlElementEditor: () => null, installBundledFonts: () => {} }, './ImageTools': { ImagePromptComposer: () => null }, './audio-extraction': { extractAudioFromVideo: async () => {} },
    '@hugeicons/react': { HugeiconsIcon: () => null }, '@hugeicons/core-free-icons': {},
  })
  const { DesignSessionCanvas } = loader.load(loader.source('pages/DesignSessionCanvas.tsx'))
  const { DesignCanvas } = loader.load(loader.source('features/design-canvas/DesignCanvas.tsx'))
  const { TaskProgress } = loader.load(loader.source('shared/ui/TaskProgress.tsx'))
  const container = document.createElement('div'); document.body.append(container)
  const root = createRoot(container)
  t.after(async () => { await React.act(async () => root.unmount()); await new Promise(resolve => setTimeout(resolve, 10)); container.remove(); dom.close() })
  const props = { sessionId: 's', cwd: '/workspace', designPath: '.monkeyai/design/s', agentRunning: Boolean(options.running), textWorkflowDisabled: Boolean(options.disabled), textWorkflowDisabledReason: options.disabledReason, onOpenProduction: () => { opened.push(true) }, onSendProductionRequest: async (prompt: string) => { requests.push(prompt) }, onSendTextPrompt: async (prompt: string) => { if (options.fail) throw new Error('发送失败'); prompts.push(prompt) } }
  const render = () => root.render(React.createElement('div', { className: 'design-session-body' },
    React.createElement(DesignSessionCanvas, { sessionId: 's', scope: { accountId: 'a', sessionId: 's' }, navigation: null }, React.createElement(DesignCanvas, props)),
    React.createElement('div', { className: 'design-session-chat' }, React.createElement(TaskProgress, { plan: [{ content: '剧本', status: 'in_progress' }, { content: '分镜', status: 'pending' }, { content: '成片', status: 'pending' }], running: props.agentRunning }), React.createElement('textarea', { 'aria-label': '聊天输入框', defaultValue: '保留我的草稿' }))))
  await React.act(async () => render())
  await dom.settle()
  return { container, prompts, requests, opened, mutations, productionCalls, note, state, render, props }
}

function addSegmentCards(f: Awaited<ReturnType<typeof setup>>, accepted = false, final = false) {
  addReadyStoryboards(f)
  f.note.production!.stage = 'film'
  delete f.note.production!.stopAfter
  const first: any = { id: 'v1', kind: 'video', title: '片段1', nodeId: 'video1', segmentGroupId: 'clip1', status: 'completed', dependsOn: [], members: [{ shotId: 'shot-1', sourceStartMs: 0, sourceEndMs: 2000 }] }
  const second: any = { id: 'v2', kind: 'video', title: '片段2', nodeId: 'video2', segmentGroupId: 'clip2', status: 'pending', dependsOn: ['v1'], members: [{ shotId: 'shot-2', sourceStartMs: 0, sourceEndMs: 2000 }] }
  const document = f.state.documents.s
  f.note.production!.jobs.push(first, ...(final ? [] : [second]), { id: 'project', kind: 'project', title: '整片', nodeId: 'project-output', status: 'pending', dependsOn: final ? ['v1'] : ['v1', 'v2'] })
  document.nodes.push({ id: 'clip1', type: 'group', title: '我的第一段', x: 1300, y: 0, width: 300, height: 220, zIndex: 4 }, { id: 'clip2', type: 'group', title: '我的第二段', x: 1700, y: 0, width: 300, height: 220, zIndex: 5 }, { id: 'video1', type: 'video', title: '视频', source: 'assets/videos/first.mp4', durationMs: 4000, groupId: 'clip1', x: 1300, y: 0, width: 300, height: 200, zIndex: 6 })
  if (accepted) {
    first.videoReview = { input: productionVideoInput(f.note.production!, first, document.nodes), decision: 'accepted', tailFrame: { nodeId: 'tail1', source: 'assets/images/tail.png', captureMs: 1999 } }
    document.nodes.push({ id: 'tail1', type: 'image', source: 'assets/images/tail.png', x: 1400, y: 0, width: 30, height: 20, zIndex: 7 })
  }
  return { first, second, document }
}

test('segment confirmation opens the actual review from its group without sending Agent text or authorizing generation', async t => {
  const f = await setup(t), { first } = addSegmentCards(f)
  await React.act(async () => f.render())
  const confirm = [...f.container.querySelectorAll('button')].find(button => button.textContent === '确认此片段')!
  assert.ok(confirm)
  await React.act(async () => confirm.click())
  assert.equal(f.container.querySelector('[data-review-job]')?.getAttribute('data-review-job'), first.id)
  assert.deepEqual(f.productionCalls, [])
  assert.deepEqual(f.prompts, [])
  assert.deepEqual(f.requests, [])
})

test('an empty card pointing to an accepted video elsewhere offers location instead of false acceptance or generation', async t => {
  const f = await setup(t), { first, document } = addSegmentCards(f, true)
  const video = document.nodes.find((node: any) => node.id === first.nodeId)
  delete video.groupId
  await React.act(async () => f.render())
  const card = f.container.querySelector('[data-canvas-node="clip1"]')!
  assert.match(card.textContent!, /视频在其他位置/)
  assert.doesNotMatch(card.textContent!, /已确认|生成下一段/)
  const locate = [...card.querySelectorAll('button')].find(button => button.textContent === '定位已有视频')!
  assert.ok(locate)
  await React.act(async () => locate.click())
  assert.deepEqual(f.productionCalls, [])
  assert.deepEqual(f.prompts, [])
  assert.deepEqual(f.requests, [])
})

test('an unaccepted first segment does not block selecting and generating the second group', async t => {
  const f = await setup(t); addSegmentCards(f)
  await React.act(async () => f.render())
  const generate = [...f.container.querySelectorAll('button')].find(button => button.textContent === '生成此片段')!
  assert.ok(generate)
  await React.act(async () => { generate.click(); generate.click() })
  assert.equal(f.productionCalls.length, 1)
  assert.deepEqual(f.productionCalls[0], { sessionId: 's', root_id: 'root', job_id: 'v2', action: 'select_segment', expected_revision: 7 })
  assert.equal(f.prompts.length, 1)
  assert.match(f.prompts[0]!, /job_id="v2"/)
  assert.match(f.prompts[0]!, /不必启动或推进整片workflow/)
  assert.equal(f.note.production!.jobs.find(job => job.id === 'v1')!.videoReview, undefined)
})

test('Generate Next Segment persists its business action before requesting current content and ignores double clicks', async t => {
  const f = await setup(t), { first } = addSegmentCards(f, true)
  let release!: () => void
  const original = f.state.production
  f.state.production = async (sessionId: string, request: any) => {
    const result = await original(sessionId, request)
    await new Promise<void>(resolve => { release = resolve })
    first.nextSegmentRequested = true
    f.note.production!.selectedVideoJobId = 'v2'
    f.note.production!.revision++
    return result
  }
  f.props.onSendTextPrompt = async (prompt: string) => { assert.equal(first.nextSegmentRequested, true); f.prompts.push(prompt) }
  await React.act(async () => f.render())
  const next = [...f.container.querySelectorAll('button')].find(button => button.textContent === '生成下一段')!
  assert.ok(next)
  await React.act(async () => { next.click(); next.click() })
  assert.deepEqual(f.productionCalls, [{ sessionId: 's', root_id: 'root', job_id: 'v1', action: 'continue_segment', expected_revision: 7 }])
  assert.equal(f.prompts.length, 0)
  await React.act(async () => release())
  assert.equal(f.prompts.length, 1)
  assert.match(f.prompts[0]!, /job_id="v2"/)
  assert.match(f.prompts[0]!, /等待片段分组卡片/)
  assert.equal([...f.container.querySelectorAll('button')].some(button => button.textContent === '生成下一段'), true, '点击过仍能再次导航，不能永久隐藏')
  await React.act(async () => [...f.container.querySelectorAll('button')].find(button => button.textContent === '生成下一段')!.click())
  assert.equal(f.productionCalls.length, 2)
  await React.act(async () => release())
  assert.equal(f.prompts.length, 2)
})

test('a failed next-segment commit never sends an Agent prompt and remains retryable', async t => {
  const f = await setup(t); addSegmentCards(f, true)
  f.state.production = async () => { throw new Error('production_revision_conflict') }
  await React.act(async () => f.render())
  await React.act(async () => [...f.container.querySelectorAll('button')].find(button => button.textContent === '生成下一段')!.click())
  assert.equal(f.prompts.length, 0)
  assert.equal([...f.container.querySelectorAll<HTMLButtonElement>('button')].find(button => button.textContent === '生成下一段')!.disabled, false)
})

test('a successful transport response without a committed next-segment request cannot start Agent preparation', async t => {
  const f = await setup(t); addSegmentCards(f, true)
  await React.act(async () => f.render())
  await React.act(async () => [...f.container.querySelectorAll('button')].find(button => button.textContent === '生成下一段')!.click())
  assert.equal(f.productionCalls.length, 1)
  assert.equal(f.prompts.length, 0)
  assert.equal([...f.container.querySelectorAll<HTMLButtonElement>('button')].find(button => button.textContent === '生成下一段')!.disabled, false)
})

test('final segment preview composes and opens the actual saved project directly without involving Agent text', async t => {
  const f = await setup(t), { document } = addSegmentCards(f, true, true), opened: string[] = []
  Object.assign(f.props, { onOpenMediaProject: (id: string) => opened.push(id) })
  f.state.production = async (sessionId: string, request: any) => {
    f.productionCalls.push({ sessionId, ...request })
    return { ...document, nodes: [...document.nodes, { id: 'project-output', type: 'media-project' }] }
  }
  await React.act(async () => f.render())
  const preview = [...f.container.querySelectorAll('button')].find(button => button.textContent === '预览整片')!
  assert.ok(preview)
  await React.act(async () => preview.click())
  assert.deepEqual(f.productionCalls, [{ sessionId: 's', root_id: 'root', action: 'preview_film', expected_revision: 7 }])
  assert.deepEqual(opened, ['project-output'])
  assert.deepEqual(f.prompts, [])
  assert.deepEqual(f.requests, [])
})

test('a running segment hides revision on its video but remains revisable from its group without unlocking or authorizing generation', async t => {
  const f = await setup(t, { mediaStatus: 'running', running: true, disabled: true })
  const video = f.container.querySelector('[data-canvas-node="video"]')!
  assert.ok(video)
  assert.equal([...video.querySelectorAll('button')].some(button => button.textContent === '修改片段'), false)
  f.note.production!.jobs[0]!.segmentGroupId = 'clip-group'
  f.state.documents.s = { ...f.state.documents.s, nodes: [...f.state.documents.s.nodes, { id: 'clip-group', type: 'group', title: '片段分组', x: 600, y: 0, width: 300, height: 220, zIndex: 2 }] }
  await React.act(async () => f.render())
  const before = structuredClone(f.note.production)
  const group = f.container.querySelector('[data-canvas-node="clip-group"]')!
  const revise = [...group.querySelectorAll('button')].find(button => button.textContent === '修改片段')!
  assert.ok(revise)
  assert.equal(revise.disabled, false, '生成中只提交修改意图，不受自由文本生成或旧容器忙碌状态拦截')
  await React.act(async () => revise.click())
  assert.equal(f.requests.length, 1)
  assert.match(f.requests[0]!, /root_id="root".*job_id="last-video"/)
  assert.match(f.requests[0]!, /prepare_revision/)
  assert.match(f.requests[0]!, /不是同意重做、取消原任务或付费生成/)
  assert.equal(f.prompts.length, 0)
  assert.equal(f.productionCalls.length, 0)
  assert.equal(f.mutations.length, 0)
  assert.deepEqual(f.note.production, before)
  assert.equal(f.opened.length, 1)
})

test('an empty renamed segment group is bound by Host metadata, not its visible title', async t => {
  const f = await setup(t, { mediaStatus: 'running' })
  f.note.production!.jobs[0]!.segmentGroupId = 'clip-group'
  f.state.documents.s = { ...f.state.documents.s, nodes: [f.note, { id: 'clip-group', type: 'group', title: '用户随便命名', x: 600, y: 0, width: 300, height: 220, zIndex: 1 }] }
  await React.act(async () => f.render())
  const revise = [...f.container.querySelectorAll('button')].find(button => button.textContent === '修改片段')!
  assert.ok(revise)
  await React.act(async () => revise.click())
  assert.match(f.requests[0]!, /job_id="last-video"/)
  assert.equal(f.productionCalls.length, 0)
})

test('clicking Generate Storyboards persists the stop boundary before requesting only manuscript generation', async t => {
  const f = await setup(t)
  const button = [...f.container.querySelectorAll('button')].find(item => item.textContent === '生成分镜')!
  assert.ok(button)
  await React.act(async () => button.click())
  assert.equal(f.prompts.length, 1)
  assert.match(f.prompts[0]!, /root_id="root"/)
  assert.match(f.prompts[0]!, /short-drama-storyboard-workflow 的 storyboard route/)
  assert.match(f.prompts[0]!, /Skill.*Workflow/)
  assert.ok(f.prompts[0]!.length < 400)
  assert.doesNotMatch(f.prompts[0]!, /short-drama-video-workflow|media_models|prepare_confirmation/)
  assert.match(f.prompts[0]!, /本次只生成到分镜为止/)
  assert.deepEqual(f.productionCalls, [{ sessionId: 's', root_id: 'root', action: 'initialize', stop_after: 'storyboard' }])
  assert.equal(f.opened.length, 1)
  assert.equal(f.mutations.length, 0, '入口不伪造时长、费用或画布产物')
  assert.equal(f.container.querySelector('[aria-label="视频制作流程"]'), null)
  assert.equal(f.container.querySelector('.production-plan-slot'), null)
  assert.equal(f.container.querySelector('[role="dialog"]'), null)
  assert.equal([...f.container.querySelectorAll('button')].some(item => /开始制作|查看产物与问题/.test(item.textContent ?? '')), false)
  assert.equal(f.container.querySelector<HTMLTextAreaElement>('textarea')?.value, '保留我的草稿')
})

test('native Agent Plan remains visible across canvas/browser switching and does not replace the input', async t => {
  const f = await setup(t, { production: true })
  await React.act(async () => (f.container.querySelector('.task-progress-trigger') as HTMLButtonElement).click())
  assert.equal(f.container.querySelectorAll('.task-progress-steps > li').length, 3)
  const input = f.container.querySelector('textarea')!
  const toggle = f.container.querySelector('.design-surface-switch button:nth-child(2)') as HTMLButtonElement
  await React.act(async () => toggle.click())
  assert.equal(f.container.querySelector('.task-progress')?.closest('[hidden]'), null)
  assert.equal(input.value, '保留我的草稿')
  assert.ok(f.container.querySelector('.design-surface-pane:not([hidden]) .design-surface-navigation'))
  await React.act(async () => (f.container.querySelector('.design-surface-pane:not([hidden]) .design-surface-navigation button') as HTMLButtonElement).click())
  const resume = [...f.container.querySelectorAll('button')].find(item => item.textContent === '生成分镜')!
  await React.act(async () => resume.click())
  assert.equal(f.prompts.length, 1)
  assert.equal(f.container.querySelectorAll('.task-progress').length, 1)
})

function addReadyStoryboards(f: Awaited<ReturnType<typeof setup>>) {
  const group = { id: 'storyboards', type: 'group', title: '已改名的分镜组', x: 1000, y: 200, width: 300, height: 220, zIndex: 2 }
  const boards = [1, 2].map(order => ({ ...f.note, production: undefined, id: `board-${order}`, title: `分镜 ${order}`, content: '时长：2 秒\n猫咪看向鱼。', textRole: 'storyboard' as const, sourceNodeId: f.note.id, groupId: group.id, x: 9000 + order * 500 }))
  f.note.production = { version: 1, revision: 7, stage: 'storyboard', stopAfter: 'storyboard', sealed: true, targetDurationMs: 4000, scriptSnapshot: f.note.content, jobs: [
    { id: 'script', kind: 'script', title: '剧本', nodeId: f.note.id, status: 'completed', dependsOn: [] },
    ...boards.map((board, index) => {
      const timing = { events: [{ kind: 'action' as const, startMs: 0, endMs: 2000, description: '猫咪看向鱼', basis: '文本估计：转头并保留观察反应' }] }
      return { id: `shot-${index + 1}`, kind: 'storyboard' as const, title: board.title!, nodeId: board.id, status: 'completed' as const, order: index + 1, durationMs: 2000, dependsOn: ['script'], timing, timingReview: { content: board.content, durationMs: 2000, timing, passed: true, notes: '第二遍检查完整动作与反应，无对白。' } }
    }),
  ] }
  f.state.documents.s = { ...f.state.documents.s, nodes: [...f.state.documents.s.nodes, group, ...boards], updatedAt: 2 }
  return { group, boards }
}

test('the storyboard group adopts all reviewed shots once and sends film continuation without changing the layout', async t => {
  const f = await setup(t)
  const { group, boards } = addReadyStoryboards(f)
  f.note.production!.videoSettings = { modelId: 'video-model', mode: 'image_to_video', aspectRatio: '16:9', resolution: '720P' }
  await React.act(async () => f.render())
  const button = f.container.querySelector(`[data-canvas-node="${group.id}"] .design-canvas-group-actions button`) as HTMLButtonElement
  assert.equal(button.textContent, '生成视频')
  assert.equal(button.disabled, false)
  const before = structuredClone(f.state.documents.s.nodes.filter((node: any) => node.id !== f.note.id))
  const production = f.state.production
  let release!: () => void
  f.state.production = async (...args: any[]) => { await new Promise<void>(resolve => { release = resolve }); return production(...args) }
  await React.act(async () => { button.click(); button.click() })
  assert.equal(f.prompts.length, 0, '先持久采用分镜，再启动后续生成')
  await React.act(async () => release())
  assert.deepEqual(f.productionCalls, [{ sessionId: 's', root_id: f.note.id, action: 'advance', expected_revision: 7 }])
  assert.equal(f.note.production!.stage, 'film')
  assert.equal(f.prompts.length, 1)
  assert.match(f.prompts[0]!, /用户已点击“生成视频”/)
  assert.match(f.prompts[0]!, /short-drama-video-workflow 的 film route/)
  assert.match(f.prompts[0]!, /不再重复确认采用分镜/)
  assert.deepEqual(f.state.documents.s.nodes.filter((node: any) => node.id !== f.note.id), before)
  assert.equal(boards.every(board => board.groupId === group.id), true)
  assert.equal(f.container.querySelector('[aria-label="分组导航"]'), null, '生成视频不会误触进入分组')
})

function videoSettingsEntry(f: Awaited<ReturnType<typeof setup>>, fixed = false) {
  const { group } = addReadyStoryboards(f), production = f.state.production
  const settings = { modelId: 'video-model', mode: 'image_to_video' as const, aspectRatio: '16:9', resolution: '720P' }
  f.state.production = async (sessionId: string, request: any) => {
    if (request.action !== 'prepare_confirmation') return production(sessionId, request)
    f.productionCalls.push({ sessionId, ...request })
    assert.equal(request.confirmation_kind, 'video_settings')
    assert.equal(request.expected_revision, f.note.production!.revision)
    f.note.production!.revision++
    if (fixed) f.note.production!.videoSettings = settings
    else f.note.production!.confirmation = { id: 'settings-confirmation', kind: 'video_settings', revision: f.note.production!.revision, fingerprint: 'settings', questions: [{ header: '画面比例', question: '视频采用哪种画面比例？', multiSelect: false, options: ['21:9', '16:9', '4:3', '1:1', '3:4', '9:16'].map(label => ({ label, description: label })) }] }
    return f.state.documents[sessionId]
  }
  const saves: any[] = []
  f.state.answerProductionQuestion = async (sessionId: string, questions: any, answers: any, binding: any) => {
    saves.push({ sessionId, questions, answers, binding })
    assert.equal(binding.rootId, f.note.id)
    assert.equal(binding.confirmationId, f.note.production!.confirmation!.id)
    f.note.production!.videoSettings = settings
    delete f.note.production!.confirmation
    f.note.production!.revision++
  }
  const click = async () => {
    await React.act(async () => f.render())
    const button = f.container.querySelector(`[data-canvas-node="${group.id}"] .design-canvas-group-actions button`) as HTMLButtonElement
    assert.equal(button.disabled, false)
    await React.act(async () => button.click())
  }
  return { click, saves }
}

const settingsRadio = (dialog: Element, ratio: string) => [...dialog.querySelectorAll('label')].find(label => label.textContent?.startsWith(ratio))?.querySelector<HTMLElement>('[role="radio"]')

test('storyboard video entry displays every supported ratio and waits for a persisted answer before starting the Agent', async t => {
  const f = await setup(t), entry = videoSettingsEntry(f)
  const save = f.state.answerProductionQuestion
  let release!: () => void
  f.state.answerProductionQuestion = async (...args: any[]) => { await new Promise<void>(resolve => { release = resolve }); return save(...args) }
  await entry.click()
  assert.deepEqual(f.productionCalls.map(call => call.action), ['advance', 'prepare_confirmation'])
  assert.equal(f.prompts.length, 0)
  const dialog = document.querySelector('[role="dialog"]')!
  assert.ok(dialog.textContent!.includes('视频生成设置'))
  for (const ratio of ['21:9', '16:9', '4:3', '1:1', '3:4', '9:16']) assert.ok(settingsRadio(dialog, ratio))
  await React.act(async () => settingsRadio(dialog, '16:9')!.click())
  const submit = [...dialog.querySelectorAll('button')].find(button => button.textContent === 'question.submit')!
  await React.act(async () => submit.click())
  assert.equal(f.prompts.length, 0, '设置保存未完成，不能启动Agent')
  await React.act(async () => release())
  assert.equal(entry.saves.length, 1)
  assert.deepEqual(entry.saves[0].answers[0].selected, ['16:9'])
  assert.equal(f.note.production!.videoSettings!.aspectRatio, '16:9')
  assert.equal(document.querySelector('[role="dialog"]'), null)
  assert.equal(f.prompts.length, 1)
  assert.equal(f.productionCalls.filter(call => call.action === 'advance').length, 1, '保存设置后不能重新采用分镜')
  assert.equal(f.productionCalls.filter(call => call.action === 'prepare_confirmation').length, 1)
})

test('video settings keep the Host-issued next stage open until final parameters are saved', async t => {
  const f = await setup(t), entry = videoSettingsEntry(f)
  let stage = 0
  f.state.answerProductionQuestion = async (_sessionId: string, questions: any[], answers: any[], binding: any) => {
    const production = f.note.production!
    assert.equal(binding.confirmationId, production.confirmation!.id)
    assert.deepEqual(questions, production.confirmation!.questions)
    if (stage++ === 0) {
      production.confirmation = { ...production.confirmation!, id: 'parameters-confirmation', revision: ++production.revision, questions: [{ header: '输出分辨率', question: '按已选策略选择输出分辨率', multiSelect: false, options: ['720p', '1080p'].map(label => ({ label, description: '' })) }] }
    } else {
      production.videoSettings = { modelId: 'video-model', mode: 'first_last_to_video', endFrameControl: true, aspectRatio: '16:9', resolution: answers[0].selected[0] }
      delete production.confirmation; production.revision++
    }
  }
  await entry.click()
  let dialog = document.querySelector('[role="dialog"]')!
  await React.act(async () => settingsRadio(dialog, '16:9')!.click())
  await React.act(async () => ([...dialog.querySelectorAll('button')].find(button => button.textContent === 'question.submit') as HTMLButtonElement).click())
  dialog = document.querySelector('[role="dialog"]')!
  assert.ok(dialog)
  assert.match(dialog.textContent!, /按已选策略选择输出分辨率/)
  assert.equal(f.prompts.length, 0)
  assert.equal(f.note.production!.videoSettings, undefined)
  await React.act(async () => settingsRadio(dialog, '1080p')!.click())
  await React.act(async () => ([...dialog.querySelectorAll('button')].find(button => button.textContent === 'question.submit') as HTMLButtonElement).click())
  assert.equal(document.querySelector('[role="dialog"]'), null)
  assert.equal(f.note.production!.videoSettings!.resolution, '1080p')
  assert.equal(f.prompts.length, 1)
  assert.deepEqual(f.productionCalls.map(call => call.action), ['advance', 'prepare_confirmation'])
})

test('dismissing entry settings does not start generation and the same film can reopen its settings', async t => {
  const f = await setup(t), entry = videoSettingsEntry(f)
  await entry.click()
  const skip = [...document.querySelectorAll('[role="dialog"] button')].find(button => button.textContent === 'question.skip') as HTMLButtonElement
  await React.act(async () => skip.click())
  assert.equal(document.querySelector('[role="dialog"]'), null)
  assert.equal(f.prompts.length, 0)
  assert.equal(f.note.production!.videoSettings, undefined)
  await entry.click()
  assert.ok(document.querySelector('[role="dialog"]'))
  assert.equal(f.productionCalls.filter(call => call.action === 'advance').length, 1)
  assert.equal(f.prompts.length, 0)
})

test('a settings save failure remains visible and never hands an unconfigured film to the Agent', async t => {
  const f = await setup(t), entry = videoSettingsEntry(f)
  f.state.answerProductionQuestion = async () => { throw new Error('设置保存失败') }
  await entry.click()
  const dialog = document.querySelector('[role="dialog"]')!
  await React.act(async () => settingsRadio(dialog, '16:9')!.click())
  await React.act(async () => ([...dialog.querySelectorAll('button')].find(button => button.textContent === 'question.submit') as HTMLButtonElement).click())
  assert.equal(dialog.querySelector('[role="alert"]')?.textContent, '设置保存失败')
  assert.equal(f.note.production!.videoSettings, undefined)
  assert.equal(f.prompts.length, 0)
})

test('fixed model settings are saved without showing a redundant selection dialog', async t => {
  const f = await setup(t), entry = videoSettingsEntry(f, true)
  await entry.click()
  assert.equal(f.note.production!.videoSettings!.aspectRatio, '16:9')
  assert.equal(document.querySelector('[role="dialog"]'), null)
  assert.equal(f.prompts.length, 1)
})

test('a failed storyboard adoption never sends the film request and keeps the group available for retry', async t => {
  const f = await setup(t)
  const { group } = addReadyStoryboards(f)
  f.state.production = async () => { throw new Error('production_revision_conflict') }
  await React.act(async () => f.render())
  const button = f.container.querySelector(`[data-canvas-node="${group.id}"] .design-canvas-group-actions button`) as HTMLButtonElement
  await React.act(async () => button.click())
  assert.equal(f.prompts.length, 0)
  assert.equal(f.note.production!.stage, 'storyboard')
  assert.equal(button.disabled, false)
})

test('the group video button stays disabled until every storyboard is reviewed and never appears on unrelated groups', async t => {
  const f = await setup(t)
  const { group, boards } = addReadyStoryboards(f)
  const shot = f.note.production!.jobs.find(job => job.kind === 'storyboard')!
  delete shot.timingReview
  f.state.documents.s.nodes.push({ ...group, id: 'unrelated', title: '普通分组' }, { ...boards[0], id: 'other-board', groupId: 'unrelated' })
  await React.act(async () => f.render())
  const button = f.container.querySelector(`[data-canvas-node="${group.id}"] .design-canvas-group-actions button`) as HTMLButtonElement
  assert.equal(button.disabled, true)
  assert.match(button.title, /复核/)
  assert.equal(document.getElementById(button.getAttribute('aria-describedby')!)?.textContent, button.title)
  await React.act(async () => button.click())
  assert.equal(f.productionCalls.length, 0)
  assert.equal(f.container.querySelector('[data-canvas-node="unrelated"] .design-canvas-group-actions'), null)
})

test('ready storyboards explain the running-session gate and become clickable as soon as the turn ends', async t => {
  const f = await setup(t, { running: true, disabled: true })
  const { group } = addReadyStoryboards(f)
  f.note.production!.videoSettings = { modelId: 'video-model', mode: 'image_to_video', aspectRatio: '16:9', resolution: '720P' }
  await React.act(async () => f.render())
  const button = f.container.querySelector(`[data-canvas-node="${group.id}"] .design-canvas-group-actions button`) as HTMLButtonElement
  assert.equal(button.disabled, true)
  assert.match(button.title, /分镜已就绪.*等待本轮执行结束/)
  await React.act(async () => button.click())
  assert.equal(f.productionCalls.length, 0)
  f.props.agentRunning = false
  f.props.textWorkflowDisabled = false
  await React.act(async () => f.render())
  assert.equal(button.disabled, false)
  assert.equal(button.hasAttribute('aria-describedby'), false)
  assert.equal(f.container.querySelector('.design-canvas-group-video-status'), null)
  await React.act(async () => button.click())
  assert.equal(f.productionCalls.length, 1)
  assert.equal(f.prompts.length, 1)
})

test('an unanswered question is distinguished from a completed turn or incomplete storyboards', async t => {
  const reason = '会话有待回答的问题，请先完成当前选择'
  const f = await setup(t, { running: true, disabled: true, disabledReason: reason })
  const { group } = addReadyStoryboards(f)
  await React.act(async () => f.render())
  const button = f.container.querySelector(`[data-canvas-node="${group.id}"] .design-canvas-group-actions button`) as HTMLButtonElement
  assert.equal(button.disabled, true)
  assert.equal(button.title, reason)
  assert.equal(f.container.querySelector('.design-canvas-group-video-status')?.textContent, reason)
  delete f.note.production!.jobs.find(job => job.kind === 'storyboard')!.timingReview
  await React.act(async () => f.render())
  assert.match(button.title, /复核/, '制作缺口优先于会话等待，不误报分镜已就绪')
})

for (const blocker of ['unsealed', 'pending', 'stale', 'root-locked', 'group-locked', 'member-locked'] as const) test(`the video entry displays its actual persistent blocker: ${blocker}`, async t => {
  const f = await setup(t)
  const { group, boards } = addReadyStoryboards(f)
  const root = f.note
  const shot = root.production!.jobs.find(job => job.kind === 'storyboard')!
  const expected = {
    unsealed: /尚未封板/, pending: /尚未全部保存/, stale: /来源剧本已变化/,
    'root-locked': /来源剧本已锁定/, 'group-locked': /分镜组或组内分镜已锁定/, 'member-locked': /分镜组或组内分镜已锁定/,
  }[blocker]
  if (blocker === 'unsealed') root.production!.sealed = false
  if (blocker === 'pending') shot.status = 'pending'
  if (blocker === 'stale') root.content += '剧情改动'
  if (blocker === 'root-locked') root.locked = true
  if (blocker === 'group-locked') Object.assign(group, { locked: true })
  if (blocker === 'member-locked') boards[0]!.locked = true
  await React.act(async () => f.render())
  const button = f.container.querySelector(`[data-canvas-node="${group.id}"] .design-canvas-group-actions button`) as HTMLButtonElement
  assert.equal(button.disabled, true)
  assert.match(button.title, expected)
  await React.act(async () => button.click())
  assert.equal(f.productionCalls.length, 0)
  assert.equal(f.prompts.length, 0)
})

for (const options of [{ running: true }, { disabled: true }]) test(`busy or unavailable sessions cannot start a second production: ${JSON.stringify(options)}`, async t => {
  const f = await setup(t, options)
  const button = [...f.container.querySelectorAll('button')].find(item => item.textContent === '生成分镜')!
  assert.equal(button.disabled, true)
  await React.act(async () => button.click())
  assert.equal(f.prompts.length, 0)
})

test('send failure preserves the original document and does not create guessed settings or paid tasks', async t => {
  const f = await setup(t, { fail: true })
  const button = [...f.container.querySelectorAll('button')].find(item => item.textContent === '生成分镜')!
  await React.act(async () => button.click())
  assert.equal(f.note.content, '猫咪找到鱼')
  assert.equal(f.note.production!.stopAfter, 'storyboard', '发送失败仍可安全重试，不丢失已持久化的停止点')
  assert.equal(f.mutations.length, 0)
  assert.equal(f.prompts.length, 0)
  assert.equal(button.disabled, false)
})

test('production video failure is displayed without a local generation task and selects its segment before continuing', async t => {
  const reason = 'media_video_generation_failed:供应商拒绝生成'
  const f = await setup(t, { mediaStatus: 'failed', mediaError: reason })
  const node = f.container.querySelector('[data-canvas-node="video"]')!
  assert.match(node.querySelector('[role="alert"]')?.textContent ?? '', /视频生成失败/)
  assert.ok(node.textContent?.includes(reason))
  const button = node.querySelector('.design-video-generation-feedback button') as HTMLButtonElement
  assert.equal(button.textContent, '继续制作')
  await React.act(async () => button.click())
  assert.equal(f.prompts.length, 1)
  assert.match(f.prompts[0]!, /root_id="root"/)
  assert.match(f.prompts[0]!, /job_id="last-video"/)
  assert.match(f.prompts[0]!, /已有任务只恢复原请求，失败不自动重提/)
  assert.doesNotMatch(f.prompts[0]!, /short-drama-video-workflow/)
  assert.deepEqual(f.productionCalls, [{ sessionId: 's', root_id: 'root', job_id: 'last-video', action: 'select_segment', expected_revision: 1 }])
  assert.deepEqual(f.mutations, [], '不从容器直接调用自由生成或绕过制作授权')

  f.note.production!.jobs[0]!.status = 'completed'
  delete f.note.production!.jobs[0]!.error
  await React.act(async () => f.render())
  assert.equal(node.querySelector('[role="alert"]'), null, '完成通知移除旧错误')
})

for (const mediaStatus of ['failed', 'running'] as const) test(`recovering an unconfirmed ${mediaStatus} video selects the clicked segment despite changed inputs and missing new-generation settings`, async t => {
  const f = await setup(t, { mediaStatus, mediaError: mediaStatus === 'failed' ? 'media_video_generation_unknown:task_id=original' : undefined })
  const production = f.note.production!
  production.jobs.unshift({ id: 'other-video', kind: 'video', title: '其他片段', nodeId: 'other-node', status: 'pending', dependsOn: [] })
  production.selectedVideoJobId = 'other-video'
  production.jobs.push({ id: 'script', kind: 'script', title: '剧本', nodeId: 'root', status: 'completed', dependsOn: [] })
  production.scriptSnapshot = '修改前的剧本'
  const job = production.jobs.find(job => job.id === 'last-video')!
  job.submitted = { kind: 'video', nodeId: 'video', prompt: '原任务正文', model: 'video-model', mode: 'text_to_video', parameters: { duration_seconds: 5 }, references: [] }
  const original = structuredClone(job)
  delete production.videoSettings
  await React.act(async () => f.render())
  const button = f.container.querySelector<HTMLButtonElement>('[data-canvas-node="video"] .design-video-generation-feedback button')!
  assert.equal(button.disabled, false)
  await React.act(async () => { button.click(); button.click() })
  assert.deepEqual(f.productionCalls, [{ sessionId: 's', root_id: 'root', job_id: 'last-video', action: 'select_segment', expected_revision: 1 }])
  assert.equal(production.selectedVideoJobId, 'last-video')
  assert.deepEqual(job, original, '恢复入口不改写已提交请求或重新授权生成')
  assert.equal(f.prompts.length, 1)
  assert.match(f.prompts[0]!, /root_id="root".*job_id="last-video"/)
  assert.match(f.prompts[0]!, /已有任务只恢复原请求，失败不自动重提/)
  assert.equal(document.querySelector('[role="dialog"]'), null, '查询原任务不要求重选视频参数')
  assert.deepEqual(f.mutations, [], '不直接提交新的自由生成任务')
})

test('recovering a historical video queries its original node without selecting or replacing the current segment', async t => {
  const f = await setup(t, { mediaStatus: 'running' })
  const production = f.note.production!, original = structuredClone(production.jobs[0]!)
  production.revisions = [{ id: 'revision', createdAt: 1, status: 'working', plan: { targetJobId: original.id, instructions: '修改此片段', first: { kind: 'original' }, last: { kind: 'none' }, settings: production.videoSettings!, durationSeconds: 5 }, replacedJobIds: [original.id], baseJobs: [original], frameInputs: [] }]
  production.jobs[0] = { ...original, nodeId: 'new-video', status: 'pending' }
  production.selectedVideoJobId = original.id
  await React.act(async () => f.render())
  const before = structuredClone(production)
  const button = f.container.querySelector<HTMLButtonElement>('[data-canvas-node="video"] .design-video-generation-feedback button')!
  assert.equal(button.textContent, '查询旧版本')
  await React.act(async () => button.click())
  assert.equal(f.requests.length, 1)
  assert.match(f.requests[0]!, /root_id="root".*node_id="video"/)
  assert.match(f.requests[0]!, /resume_version查询原任务/)
  assert.deepEqual(f.productionCalls, [])
  assert.deepEqual(f.prompts, [])
  assert.deepEqual(production, before)
})

test('a video recovery without a persisted segment selection never sends an Agent prompt', async t => {
  const f = await setup(t, { mediaStatus: 'running' })
  f.note.production!.selectedVideoJobId = undefined
  f.state.production = async (sessionId: string, request: any) => {
    f.productionCalls.push({ sessionId, ...request })
    return f.state.documents[sessionId]
  }
  const button = f.container.querySelector<HTMLButtonElement>('[data-canvas-node="video"] .design-video-generation-feedback button')!
  await React.act(async () => button.click())
  assert.equal(f.productionCalls.length, 1)
  assert.equal(f.prompts.length, 0)
  assert.equal(button.disabled, false)
})

for (const mediaStatus of ['failed', 'running'] as const) test(`production ${mediaStatus} with unknown outcome is not mislabeled as failure or active generation`, async t => {
  const f = await setup(t, { mediaStatus, mediaError: 'media_video_generation_unknown:task_id=original' })
  const node = f.container.querySelector('[data-canvas-node="video"]')!
  assert.match(node.querySelector('[role="alert"]')?.textContent ?? '', /暂未确认生成结果/)
  assert.equal(node.querySelector('.design-canvas-node-content.is-processing'), null)
  f.state.activity = { s: { sessionId: 's', revision: 1, tasks: [{ nodeId: 'video', kind: 'generating' }] } }
  await React.act(async () => f.render())
  assert.equal(node.querySelector('[role="alert"]'), null, '查询原任务期间隐藏旧错误')
  assert.ok(node.querySelector('.design-canvas-node-content.is-processing'))
})
