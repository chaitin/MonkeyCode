/**
 * [INPUT]: 依赖真实画布、制作流程、协议节点与隔离 DOM。
 * [OUTPUT]: 验证制作请求、进度恢复、失败提示和工作区切换时的内容保留。
 * [POS]: 画布制作交互回归；服务调用由可观察的替身承接，宿主显式提供本机设备目标。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
import assert from 'node:assert/strict'
import test, { before } from 'node:test'
import * as React from 'react'
import { productionVideoInput, type CanvasDocument, type CanvasNode, type TextCanvasNode } from '@monkeyai/protocol'
import { createMarkdownDom } from './helpers/markdown-dom.ts'
import { createSourceLoader, initTestI18n } from './helpers/load-source.ts'

before(async () => { await initTestI18n('zh-CN') })

async function setup(t: { after(fn: () => Promise<void>): void }, options: { production?: boolean; running?: boolean; disabled?: boolean; fail?: boolean; mediaStatus?: 'failed' | 'running' | 'completed'; mediaError?: string } = {}) {
  const dom = createMarkdownDom()
  if (!window.PointerEvent) Object.defineProperty(window, 'PointerEvent', { configurable: true, value: window.MouseEvent })
  const { createRoot } = await import('react-dom/client')
  const note: TextCanvasNode = { id: 'root', type: 'text', title: '剧本 · EP001', content: '猫咪找到鱼', x: 0, y: 0, width: 400, height: 300, zIndex: 0, fontFamily: 'Arial', fontSize: 14, fontWeight: 400, color: '#111111', textAlign: 'left', lineHeight: 1.6, letterSpacing: 0, ...(options.production ? { production: { version: 2 as const, id: 'operation', source: { nodeId: 'origin', content: 'source' }, revision: 0, kind: 'storyboard' as const, sealed: true, jobs: [{ inputContent: 'source', id: 'script', kind: 'script' as const, title: '剧本', nodeId: 'script-output', status: 'completed' as const, dependsOn: [] }] } } : {}) }
  if (options.mediaStatus) {
    note.production = { version: 2, id: 'operation', source: { nodeId: 'origin', content: 'source' }, revision: 1, kind: 'video', sealed: true, videoSettings: { modelId: 'video-model', mode: 'image_to_video', aspectRatio: '16:9', resolution: '720P' }, jobs: [{ id: 'last-video', kind: 'video', title: '最后一镜', nodeId: 'video', status: options.mediaStatus, dependsOn: [], error: options.mediaError }] }
  }
  const prompts: string[] = [], requests: string[] = [], opened: boolean[] = [], mutations: unknown[] = [], productionCalls: any[] = []
  const state: any = {
    documents: { s: { id: 'canvas', schemaVersion: 1, title: '制作', nodes: [note], createdAt: 1, updatedAt: 1 } },
    loading: {}, errors: {}, splitting: {}, processing: {}, generating: {}, selected: { s: { nodeIds: ['root'], focusedNodeId: 'root' } },
    load: async () => {}, apply: async (...args: unknown[]) => { mutations.push(args) }, select: () => {}, undo: async () => {}, redo: async () => {}, changed: () => {}, activityChanged: () => {}, juryChanged: () => {},
  }
  state.production = async (sessionId: string, request: any) => {
    productionCalls.push({ sessionId, ...request })
    if (request.action === 'create_storyboards') {
      const canvas = state.documents[sessionId] as CanvasDocument
      const original = canvas.nodes.find(node => node.id === request.root_id) as TextCanvasNode
      assert.equal(request.expected_source_content, original.content)
      const operation: TextCanvasNode = { ...structuredClone(original), id: request.operation_id, sourceNodeId: original.id, sourceContent: original.content, production: { version: 2, id: request.operation_id, kind: 'storyboard', source: { nodeId: original.id, content: original.content }, revision: 0, sealed: false, jobs: [{ id: 'script', kind: 'script', title: 'source', nodeId: request.operation_id, status: 'completed', dependsOn: [], inputContent: original.content }] } }
      delete operation.groupId
      canvas.nodes.push(operation)
    } else if (request.action === 'prepare_video_plan') {
      const canvas = state.documents[sessionId] as CanvasDocument
      const root = canvas.nodes.find(node => node.id === request.root_id) as TextCanvasNode
      assert.equal(request.expected_revision, root.production!.revision)
      root.production!.jobs.push({ id: 'video-plan-test', kind: 'plan', title: '视频制作方案', nodeId: 'video-plan-output', status: 'pending', dependsOn: root.production!.jobs.filter(job => job.kind === 'storyboard' && canvas.nodes.some(node => node.id === job.nodeId && node.groupId === request.group_id)).map(job => job.id), storyboardGroupId: request.group_id })
      root.production!.revision++
    }
    const saved = state.documents[sessionId] as CanvasDocument
    state.documents[sessionId] = { ...saved, nodes: [...saved.nodes], updatedAt: saved.updatedAt + 1 }
    return state.documents[sessionId]
  }
  if (options.mediaStatus) state.documents.s.nodes.push({ id: 'video', type: 'video', empty: true, x: 500, y: 0, width: 640, height: 360, zIndex: 1 })
  const useDesignCanvas = Object.assign((selector: (value: any) => unknown) => selector(state), { getState: () => state })
  const loader = createSourceLoader({
    '@/features/browser-control/BrowserControl': { BrowserControlPanel: () => null },
    '@/features/workspace/WorkspacePanel': { WorkspacePanel: () => null },
    '@/entities/tool-call/ToolDetails': { ToolDetails: () => null },
    '@/entities/design-canvas/store': { useDesignCanvas },
    '@/services/acp': { onConnection: () => () => {}, connect: async () => ({ request: async () => ({ kind: 'unavailable' }) }) },
    '@/services/design': { onDesignNotification: () => () => {} },
    '@/features/sessions/store': { useSessions: { getState: () => ({ applyDesign() {}, reloadDesign() {} }) } },
    '@/services/host': { windowTarget: () => undefined, host: { browser: { onResearch: () => () => {}, onBuiltinVisibility: () => () => {}, reportBuiltinVisibility: async () => {} } } },
    '@/features/workspace/BrowserPane': { BrowserPane: ({ surfaceNavigation }: { surfaceNavigation?: React.ReactNode }) => React.createElement('div', { 'data-browser': true }, surfaceNavigation, '浏览器内容') },
    './DesignBrowserSurface': { DesignBrowserSurface: () => null }, './CanvasNavigation': { CanvasNavigation: () => null }, './CanvasHelpMenu': { CanvasHelpMenu: () => null },
    './HtmlElementEditor': { HtmlElementEditor: () => null, installBundledFonts: () => {} }, './ImageTools': { ImagePromptComposer: () => null }, './audio-extraction': { extractAudioFromVideo: async () => {} },
    '@hugeicons/react': { HugeiconsIcon: () => null }, '@hugeicons/core-free-icons': {},
  })
  const { SessionTools } = loader.load(loader.source('pages/SessionTools.tsx'))
  const { DesignCanvas } = loader.load(loader.source('features/design-canvas/DesignCanvas.tsx'))
  const { TaskProgress } = loader.load(loader.source('shared/ui/TaskProgress.tsx'))
  const container = document.createElement('div'); document.body.append(container)
  const root = createRoot(container)
  t.after(async () => { await React.act(async () => root.unmount()); await new Promise(resolve => setTimeout(resolve, 10)); container.remove(); dom.close() })
  const props = { sessionId: 's', cwd: '/workspace', designPath: '.monkeyai/design/s', agentRunning: Boolean(options.running), textWorkflowDisabled: Boolean(options.disabled), onOpenProduction: () => { opened.push(true) }, onSendProductionRequest: async (prompt: string) => { requests.push(prompt) }, onSendTextPrompt: async (prompt: string) => { if (options.fail) throw new Error('发送失败'); prompts.push(prompt) } }
  let panels = ['canvas']
  const openPanel = (tool: string) => { if (!panels.includes(tool)) panels = [...panels, tool]; render() }
  const closePanel = (tool: string) => { panels = panels.filter(id => id !== tool); render() }
  const render = () => root.render(React.createElement('div', { className: 'session-workspace' },
    React.createElement(SessionTools, { design: true, sessionId: 's', scope: { accountId: 'a', sessionId: 's' }, navigation: null, panels, onOpenPanel: openPanel, onClosePanel: closePanel, onReorder: (next: string[]) => { panels = next; render() } }, React.createElement(DesignCanvas, props)),
    React.createElement('div', { className: 'session-workspace-chat' }, React.createElement(TaskProgress, { plan: [{ content: '核对用户要求', status: 'completed' }, { content: '整理本次交付', status: 'in_progress' }], running: props.agentRunning }), React.createElement('textarea', { 'aria-label': '聊天输入框', defaultValue: '保留我的草稿' }))))
  await React.act(async () => render())
  await dom.settle()
  return { container, prompts, requests, opened, mutations, productionCalls, note, state, render, props, openPanel, closePanel }
}

function addSegmentCards(f: Awaited<ReturnType<typeof setup>>, accepted = false, final = false) {
  addReadyStoryboards(f)
  f.note.production!.kind = 'video'
  const first: any = { id: 'v1', kind: 'video', title: '片段1', nodeId: 'video1', segmentGroupId: 'clip1', status: 'completed', dependsOn: [], members: [{ shotId: 'shot-1', sourceStartMs: 0, sourceEndMs: 2000 }] }
  const second: any = { id: 'v2', kind: 'video', title: '片段2', nodeId: 'video2', segmentGroupId: 'clip2', status: 'pending', dependsOn: ['v1'], members: [{ shotId: 'shot-2', sourceStartMs: 0, sourceEndMs: 2000 }] }
  const document = f.state.documents.s
  f.note.production!.jobs.push(first, ...(final ? [] : [second]))
  document.nodes.push({ id: 'clip1', type: 'group', title: '我的第一段', x: 1300, y: 0, width: 300, height: 220, zIndex: 4 }, { id: 'clip2', type: 'group', title: '我的第二段', x: 1700, y: 0, width: 300, height: 220, zIndex: 5 }, { id: 'video1', type: 'video', title: '视频', source: 'assets/videos/first.mp4', durationMs: 4000, groupId: 'clip1', x: 1300, y: 0, width: 300, height: 200, zIndex: 6 })
  if (accepted) {
    first.videoReview = { input: productionVideoInput(f.note.production!, first, document.nodes), decision: 'accepted', tailFrame: { nodeId: 'tail1', source: 'assets/images/tail.png', captureMs: 1999 } }
    document.nodes.push({ id: 'tail1', type: 'image', source: 'assets/images/tail.png', x: 1400, y: 0, width: 30, height: 20, zIndex: 7 })
  }
  return { first, second, document }
}

test('ordinary manuscript starts full script and storyboard creation without mutating the source', async t => {
  const f = await setup(t)
  const original = structuredClone(f.note)
  await React.act(async () => f.render())
  const button = [...f.container.querySelectorAll('button')].find(item => item.textContent === '生成剧本与分镜')!
  assert.ok(button)
  await React.act(async () => button.click())
  assert.equal(f.productionCalls.length, 1)
  assert.equal(f.productionCalls[0].action, 'create_storyboards')
  assert.equal(f.productionCalls[0].root_id, original.id)
  assert.equal(f.productionCalls[0].expected_source_content, original.content)
  assert.notEqual(f.productionCalls[0].operation_id, original.id)
  assert.deepEqual(f.note, original)
  assert.equal(f.prompts.length, 1)
  assert.match(f.prompts[0]!, /short-drama-write/)
  assert.match(f.prompts[0]!, /视觉设定和可编辑的逐镜分镜组/)
  await React.act(async () => f.render())
  const operationId = f.productionCalls[0].operation_id
  assert.equal(f.container.querySelector(`[data-canvas-node="${operationId}"]`), null, '内部任务不能作为重复文本容器渲染')
  assert.equal(f.container.querySelectorAll('[data-canvas-node]').length, 1)
  const buttons = [...f.container.querySelectorAll('button')].map(item => item.textContent)
  assert.equal(buttons.includes('继续创作'), false, '来源文稿不能变成历史任务的续跑入口')
  assert.equal(buttons.includes('新建分镜方案'), false, '不再并列两个创作入口')
  const again = [...f.container.querySelectorAll('button')].find(item => item.textContent === '生成剧本与分镜')!
  assert.ok(again, '原稿保留新建创作入口')
  await React.act(async () => again.click())
  assert.equal(f.productionCalls.length, 2, '每次点击都是新的独立操作')
  assert.notEqual(f.productionCalls[1].operation_id, operationId)
  assert.match(f.prompts[1]!, new RegExp(f.productionCalls[1].operation_id))
})

test('a workflow script starts a new storyboard operation from its own current content', async t => {
  const f = await setup(t, { production: true })
  const script: TextCanvasNode = { ...f.note, id: 'script-output', textRole: 'script', content: '完整剧本：橘猫进入厨房。', production: undefined, sourceNodeId: f.note.id }
  delete f.note.production!.jobs[0]!.inputContent
  f.note.production!.jobs[0]!.adoptedContent = script.content
  f.state.documents.s = { ...f.state.documents.s, nodes: [...f.state.documents.s.nodes, script] }
  f.state.selected = { s: { nodeIds: [script.id], focusedNodeId: script.id } }
  await React.act(async () => f.render())
  const button = [...f.container.querySelectorAll('button')].find(item => item.textContent === '生成视觉设定与分镜')!
  assert.ok(button)
  await React.act(async () => button.click())
  assert.equal(f.productionCalls.length, 1)
  assert.equal(f.productionCalls[0].action, 'create_storyboards')
  assert.equal(f.productionCalls[0].root_id, script.id)
  assert.equal(f.productionCalls[0].expected_source_content, script.content)
  assert.equal(f.prompts.length, 1)
  assert.match(f.prompts[0]!, /short-drama-storyboard-workflow/)
  assert.equal([...f.container.querySelectorAll('button')].some(item => item.textContent === '新建分镜方案'), false)
})

for (const imported of [false, true]) test(`storyboard groups and shots have no legacy direct-video entry: imported=${imported}`, async t => {
  const f = await setup(t, { production: true })
  const { group, boards } = addReadyStoryboards(f)
  if (imported) {
    const video = structuredClone(f.note)
    video.id = 'prior-video-operation'
    video.production!.kind = 'video'
    f.state.documents.s.nodes.unshift(video)
  }
  const before = structuredClone(f.state.documents.s)
  await React.act(async () => f.render())
  const card = f.container.querySelector(`[data-canvas-node="${group.id}"]`)!
  assert.equal([...card.querySelectorAll('button')].some(button => /^(生成视频|制作视频|生成此镜视频|生成所选分镜视频)$/.test(button.textContent?.trim() ?? '')), false)
  const enter = card.querySelector<HTMLButtonElement>('button[aria-label^="进入分组"]')!
  assert.ok(enter)
  await React.act(async () => enter.click())
  for (const ids of [[boards[0]!.id], boards.map(board => board.id)]) {
    f.state.selected = { s: { nodeIds: ids, focusedNodeId: ids[0] } }
    await React.act(async () => f.render())
    assert.equal([...f.container.querySelectorAll('button')].some(button => /^(生成视频|制作视频|生成此镜视频|生成所选分镜视频|生成分镜)$/.test(button.textContent?.trim() ?? '')), false)
  }
  assert.deepEqual(f.productionCalls, [])
  assert.deepEqual(f.prompts, [])
  assert.deepEqual(f.state.documents.s, before)
})

for (const imported of [false, true]) test(`video-plan button adopts only the clicked group and ignores repeated clicks: imported=${imported}`, async t => {
  const f = await setup(t, { production: true })
  const { group, boards } = addReadyStoryboards(f)
  if (imported) { const video = structuredClone(f.note); video.id = 'prior-video-operation'; video.production!.kind = 'video'; f.state.documents.s.nodes.unshift(video) }
  const before = structuredClone(f.state.documents.s)
  await React.act(async () => f.render())
  const card = f.container.querySelector(`[data-canvas-node="${group.id}"]`)!
  const generate = [...card.querySelectorAll('button')].find(button => button.textContent === '生成视频制作方案')!
  assert.ok(generate)
  assert.equal(generate.disabled, false)
  assert.equal(f.productionCalls.length, 0)
  await React.act(async () => { generate.click(); generate.click() })
  assert.deepEqual(f.productionCalls, [{ sessionId: 's', root_id: f.note.id, group_id: group.id, action: 'prepare_video_plan', expected_revision: 7 }])
  assert.equal(f.prompts.length, 1)
  assert.match(f.prompts[0]!, /用户点击分镜组“生成视频制作方案”/)
  assert.match(f.prompts[0]!, /job_id="video-plan-test"/)
  assert.match(f.prompts[0]!, /保存.*结束Workflow及本轮执行/)
  assert.match(f.prompts[0]!, /不创建视频操作、图片\/视频任务、空片段组或工程/)
  assert.deepEqual(f.state.documents.s.nodes.filter((node: CanvasNode) => boards.some(board => board.id === node.id)), before.nodes.filter((node: CanvasNode) => boards.some(board => board.id === node.id)))
  assert.equal(f.state.documents.s.nodes.length, before.nodes.length)
  assert.equal(f.mutations.length, 0)
})

for (const options of [{ running: true }, { disabled: true }, { unreviewed: true }, { locked: true }]) test(`video-plan button explains unavailable inputs without launching: ${JSON.stringify(options)}`, async t => {
  const f = await setup(t, { running: 'running' in options, disabled: 'disabled' in options }), { group } = addReadyStoryboards(f)
  if ('unreviewed' in options) delete f.note.production!.jobs.find(job => job.kind === 'storyboard')!.timingReview
  if ('locked' in options) Object.assign(group, { locked: true })
  await React.act(async () => f.render())
  const card = f.container.querySelector(`[data-canvas-node="${group.id}"]`)!
  const generate = [...card.querySelectorAll('button')].find(button => button.textContent === '生成视频制作方案')!
  assert.ok(generate)
  assert.equal(generate.disabled, true)
  assert.ok(generate.title)
  await React.act(async () => generate.click())
  assert.equal(f.productionCalls.length, 0)
  assert.equal(f.prompts.length, 0)
})

test('分镜方案在阿语下说明时长复核，改名草稿和原制作请求保持独立', async t => {
  const i18n = await initTestI18n('zh-CN', 'ar')
  const f = await setup(t)
  const { group } = addReadyStoryboards(f)
  delete f.note.production!.jobs.find(job => job.kind === 'storyboard')!.timingReview
  await React.act(async () => f.render())
  const card = f.container.querySelector(`[data-canvas-node="${group.id}"]`)!
  await React.act(async () => card.querySelector<HTMLElement>('.design-canvas-group-title')!.click())
  const input = card.querySelector<HTMLInputElement>('input')!
  const initialName = input.value
  const name = 'Chapter 2 · الفصل الثاني'
  const setValue = Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, 'value')!.set!
  await React.act(async () => {
    setValue.call(input, name)
    input.dispatchEvent(new window.Event('input', { bubbles: true }))
  })
  await React.act(async () => { await i18n.changeLanguage('ar') })
  const plan = [...card.querySelectorAll('button')].find(button => button.textContent === i18n.t('canvasGroup.plan'))!
  assert.equal(plan.title, i18n.t('canvasGroup.reviewTiming'))
  assert.equal(plan.disabled, true)
  assert.equal(card.querySelector('input'), input)
  assert.equal(input.value, name)
  assert.equal(group.title, initialName)
  assert.deepEqual(f.productionCalls, [])
  await React.act(async () => { await i18n.changeLanguage('zh-CN') })
})

test('a legacy storyboard has no video creation entry and remains unchanged', async t => {
  const f = await setup(t)
  f.note.textRole = 'storyboard'
  f.note.sourceNodeId = 'deleted-legacy-script'
  const before = structuredClone(f.state.documents.s)
  await React.act(async () => f.render())
  assert.equal([...f.container.querySelectorAll('button')].some(button => /生成.*视频|生成.*分镜/.test(button.textContent ?? '')), false)
  assert.deepEqual(f.productionCalls, [])
  assert.deepEqual(f.prompts, [])
  assert.deepEqual(f.state.documents.s, before)
})

for (const status of ['pending', 'running', 'failed', 'completed', 'accepted', 'rejected', 'moved', 'renamed'] as const) test(`saved segment groups only offer entering their contents: ${status}`, async t => {
  const f = await setup(t), { first, document } = addSegmentCards(f, status === 'accepted')
  if (['pending', 'running', 'failed', 'completed'].includes(status)) first.status = status
  if (status === 'rejected') first.videoReview = { input: productionVideoInput(f.note.production!, first, document.nodes), decision: 'rejected' }
  if (status === 'moved') delete document.nodes.find((node: any) => node.id === first.nodeId).groupId
  if (status === 'renamed') document.nodes.find((node: any) => node.id === 'clip1').title = '自定义片段名'
  const before = structuredClone(document)
  await React.act(async () => f.render())
  for (const id of ['clip1', 'clip2']) {
    const card = f.container.querySelector(`[data-canvas-node="${id}"]`)!
    assert.equal(card.querySelector('.design-canvas-group-actions'), null)
    const buttons = [...card.querySelectorAll('button')]
    assert.equal(buttons.length, 1)
    assert.match(buttons[0]!.getAttribute('aria-label')!, /^进入分组/)
    assert.doesNotMatch(card.textContent!, /生成此片段|继续制作|修改片段|输入版本|确认此片段|生成下一段|创建本段工程/)
  }
  const enter = f.container.querySelector<HTMLButtonElement>('[data-canvas-node="clip1"] button[aria-label^="进入分组"]')!
  await React.act(async () => enter.click())
  assert.deepEqual(f.productionCalls, [])
  assert.deepEqual(f.prompts, [])
  assert.deepEqual(f.requests, [])
  assert.deepEqual(f.state.documents.s, before)
})

test('starting storyboards creates an independent operation without changing the source or approving media', async t => {
  const f = await setup(t)
  const original = structuredClone(f.note)
  const button = [...f.container.querySelectorAll('button')].find(item => item.textContent === '生成剧本与分镜')!
  assert.ok(button)
  await React.act(async () => button.click())
  assert.equal(f.prompts.length, 1)
  assert.equal(f.productionCalls.length, 1)
  assert.equal(f.productionCalls[0].action, 'create_storyboards')
  assert.match(f.prompts[0]!, new RegExp(`root_id="${f.productionCalls[0].operation_id}"`))
  assert.match(f.prompts[0]!, /short-drama-storyboard-workflow 的 storyboard route/)
  assert.match(f.prompts[0]!, /Skill\/Workflow/)
  assert.match(f.prompts[0]!, /先读取真实画布及制作记录/)
  assert.match(f.prompts[0]!, /可信界面已创建独立操作/)
  assert.match(f.prompts[0]!, /用户已明确的不重复问/)
  assert.doesNotMatch(f.prompts[0]!, /short-drama-video-workflow|media_models|prepare_confirmation/)
  assert.match(f.prompts[0]!, /本次只生成到分镜为止/)
  assert.deepEqual(f.note, original, '新建独立操作不修改来源文稿')
  assert.equal(f.opened.length, 1)
  assert.equal(f.mutations.length, 0, '入口不伪造时长、费用或画布产物')
  assert.equal(f.container.querySelector('[aria-label="视频制作流程"]'), null)
  assert.equal(f.container.querySelector('.production-plan-slot'), null)
  assert.equal(f.container.querySelector('[role="dialog"]'), null)
  assert.equal([...f.container.querySelectorAll('button')].some(item => /开始制作|查看产物与问题/.test(item.textContent ?? '')), false)
  assert.equal(f.container.querySelector<HTMLTextAreaElement>('textarea')?.value, '保留我的草稿')
})

test('a group video-plan toolbar keeps preview without script or storyboard creation', async t => {
  const f = await setup(t)
  const { group } = addReadyStoryboards(f)
  const plan = { ...f.note, id: 'video-plan', title: '视频制作方案', production: undefined }
  f.note.production!.jobs.push({ id: 'plan', kind: 'plan', title: plan.title, nodeId: plan.id, status: 'completed', dependsOn: ['script'], storyboardGroupId: group.id })
  f.state.documents.s.nodes.push(plan)
  f.state.selected = { s: { nodeIds: [plan.id], focusedNodeId: plan.id } }
  await React.act(async () => f.render())
  const toolbar = f.container.querySelector('.design-canvas-text-toolbar')!
  assert.ok(toolbar)
  const labels = [...toolbar.querySelectorAll('button')].map(button => button.textContent)
  assert.ok(labels.includes('预览'))
  assert.equal(labels.some(label => /生成剧本|生成分镜|生成视觉设定/.test(label ?? '')), false)
  assert.equal(f.productionCalls.length, 0)
})

for (const state of ['existing', 'deleted', 'film'] as const) test(`storyboards from a director plan preserve prior operations and outputs: ${state}`, async t => {
  const f = await setup(t)
  const { group, boards } = addReadyStoryboards(f)
  const plan = { ...f.note, id: 'director-plan', title: '整片制作计划', content: '# 整片制作计划\n猫咪发现鱼。', production: undefined }
  f.note.production!.jobs.push({ id: 'plan', kind: 'plan', title: plan.title, nodeId: plan.id, status: 'completed', dependsOn: ['script'] })
  f.state.documents.s.nodes.push(plan)
  if (state === 'deleted') f.state.documents.s.nodes = f.state.documents.s.nodes.filter((node: any) => node.id !== group.id && !boards.some(board => board.id === node.id))
  if (state === 'film') { f.note.production!.kind = 'video';  }
  f.state.selected = { s: { nodeIds: [plan.id], focusedNodeId: plan.id } }
  const before = structuredClone(f.state.documents.s)
  await React.act(async () => f.render())
  const button = [...f.container.querySelectorAll('button')].find(item => item.textContent === '生成剧本与分镜')!
  assert.ok(button)
  await React.act(async () => button.click())
  assert.equal(f.prompts.length, 1)
  assert.match(f.prompts[0]!, /short-drama-storyboard-workflow 的 storyboard route/)
  assert.match(f.prompts[0]!, /可信界面已创建独立操作/)
  assert.equal(f.productionCalls.length, 1)
  assert.equal(f.productionCalls[0].root_id, plan.id)
  assert.equal(f.productionCalls[0].action, 'create_storyboards')
  assert.deepEqual(f.state.documents.s.nodes.filter((node: CanvasNode) => node.id !== f.productionCalls[0].operation_id), before.nodes)
})

test('a manuscript with video history still offers Generate Storyboards rather than silently resuming video', async t => {
  const f = await setup(t)
  addSegmentCards(f)
  const before = structuredClone(f.state.documents.s)
  await React.act(async () => f.render())
  const toolbar = f.container.querySelector('.design-canvas-text-toolbar') ?? f.container
  const button = [...toolbar.querySelectorAll('button')].find(item => item.textContent === '生成剧本与分镜')!
  assert.ok(button)
  await React.act(async () => button.click())
  assert.equal(f.prompts.length, 1)
  assert.match(f.prompts[0]!, /short-drama-storyboard-workflow 的 storyboard route/)
  assert.doesNotMatch(f.prompts[0]!, /short-drama-video-workflow/)
  assert.equal(f.productionCalls.length, 1)
  assert.equal(f.productionCalls[0].action, 'create_storyboards')
  assert.deepEqual(f.state.documents.s.nodes.filter((node: CanvasNode) => node.id !== f.productionCalls[0].operation_id), before.nodes)
  assert.ok(f.container.querySelector('[data-canvas-node="clip1"]'), '原片段分组保留')
})

test('generic user task tracking remains visible across canvas/browser switching and does not replace the input', async t => {
  const f = await setup(t, { production: true })
  await React.act(async () => (f.container.querySelector('.task-progress-trigger') as HTMLButtonElement).click())
  assert.equal(f.container.querySelectorAll('.task-progress-steps > li').length, 2)
  const input = f.container.querySelector('textarea')!
  await React.act(async () => f.openPanel('browser'))
  assert.equal(f.container.querySelector('.task-progress')?.closest('[hidden]'), null)
  assert.equal(input.value, '保留我的草稿')
  assert.ok(f.container.querySelector('[data-browser]'))
  await React.act(async () => f.closePanel('browser'))
  const resume = [...f.container.querySelectorAll('button')].find(item => item.textContent === '生成剧本与分镜')!
  await React.act(async () => resume.click())
  assert.equal(f.prompts.length, 1)
  assert.equal(f.container.querySelectorAll('.task-progress').length, 1)
})

function addReadyStoryboards(f: Awaited<ReturnType<typeof setup>>) {
  const group = { id: 'storyboards', type: 'group', title: '已改名的分镜组', x: 1000, y: 200, width: 300, height: 220, zIndex: 2 }
  const boards = [1, 2].map(order => ({ ...f.note, production: undefined, id: `board-${order}`, title: `分镜 ${order}`, content: '时长：2 秒\n猫咪看向鱼。', textRole: 'storyboard' as const, sourceNodeId: f.note.id, groupId: group.id, x: 9000 + order * 500 }))
  f.note.production = { version: 2, id: 'operation', source: { nodeId: 'origin', content: 'source' }, revision: 7, kind: 'storyboard', sealed: true, targetDurationMs: 4000, jobs: [
    { inputContent: 'source', id: 'script', kind: 'script', title: '剧本', nodeId: f.note.id, status: 'completed', dependsOn: [] },
    ...boards.map((board, index) => {
      const timing = { events: [{ kind: 'action' as const, startMs: 0, endMs: 2000, description: '猫咪看向鱼', basis: '文本估计：转头并保留观察反应' }] }
      return { id: `shot-${index + 1}`, kind: 'storyboard' as const, title: board.title!, nodeId: board.id, status: 'completed' as const, order: index + 1, durationMs: 2000, dependsOn: ['script'], timing, timingReview: { content: board.content, durationMs: 2000, timing, passed: true, notes: '第二遍检查完整动作与反应，无对白。' } }
    }),
  ] }
  f.state.documents.s = { ...f.state.documents.s, nodes: [...f.state.documents.s.nodes, group, ...boards], updatedAt: 2 }
  return { group, boards }
}

for (const running of [false, true]) test(`storyboard groups do not restore legacy direct-generation controls when unreviewed: running=${running}`, async t => {
  const f = await setup(t, { running, disabled: running })
  const { group } = addReadyStoryboards(f)
  delete f.note.production!.jobs.find(job => job.kind === 'storyboard')!.timingReview
  await React.act(async () => f.render())
  const card = f.container.querySelector(`[data-canvas-node="${group.id}"]`)!
  assert.equal([...card.querySelectorAll('button')].some(button => /^(生成视频|制作视频|生成此镜视频|生成所选分镜视频)$/.test(button.textContent?.trim() ?? '')), false)
  assert.ok(card.querySelector('button[aria-label^="进入分组"]'))
  assert.deepEqual(f.productionCalls, [])
  assert.deepEqual(f.prompts, [])
})

for (const options of [{ running: true }, { disabled: true }]) test(`busy or unavailable sessions cannot start a second production: ${JSON.stringify(options)}`, async t => {
  const f = await setup(t, options)
  const button = [...f.container.querySelectorAll('button')].find(item => item.textContent === '生成剧本与分镜')!
  assert.equal(button.disabled, true)
  await React.act(async () => button.click())
  assert.equal(f.prompts.length, 0)
})

test('send failure preserves the source and saved operation without creating settings or paid tasks', async t => {
  const f = await setup(t, { fail: true })
  const button = [...f.container.querySelectorAll('button')].find(item => item.textContent === '生成剧本与分镜')!
  await React.act(async () => button.click())
  assert.equal(f.note.content, '猫咪找到鱼')
  assert.equal(f.note.production, undefined, '发送失败也不修改来源制作记录')
  assert.equal(f.productionCalls.length, 1)
  assert.equal(f.productionCalls[0].action, 'create_storyboards')
  const operation = f.state.documents.s.nodes.find((node: CanvasNode) => node.id === f.productionCalls[0].operation_id) as TextCanvasNode
  assert.ok(operation, '发送失败不删除已保存的独立操作')
  assert.equal(operation.production!.videoSettings, undefined)
  assert.equal(operation.production!.jobs.some(job => job.media || job.approved || job.submitted), false)
  assert.equal(f.mutations.length, 0)
  assert.equal(f.prompts.length, 0)
  assert.equal(button.disabled, false)
})

test('production video failure queries its original task without selecting or generating', async t => {
  const reason = 'media_video_generation_failed:供应商拒绝生成'
  const f = await setup(t, { mediaStatus: 'failed', mediaError: reason })
  const node = f.container.querySelector('[data-canvas-node="video"]')!
  assert.match(node.querySelector('[role="alert"]')?.textContent ?? '', /视频生成失败/)
  assert.ok(node.textContent?.includes(reason))
  const button = node.querySelector('.design-video-generation-feedback button') as HTMLButtonElement
  assert.equal(button.textContent, '继续查询')
  await React.act(async () => button.click())
  assert.equal(f.prompts.length, 1)
  assert.match(f.prompts[0]!, /root_id="root"/)
  assert.match(f.prompts[0]!, /job_id="last-video"/)
  assert.match(f.prompts[0]!, /resume_task查询原请求.*不POST新请求、不自动重试失败任务/)
  assert.doesNotMatch(f.prompts[0]!, /short-drama-video-workflow/)
  assert.deepEqual(f.productionCalls, [], '查询入口不修改片段选择或旧编排状态')
  assert.deepEqual(f.mutations, [], '不从容器直接调用自由生成或绕过制作授权')

  f.note.production!.jobs[0]!.status = 'completed'
  delete f.note.production!.jobs[0]!.error
  await React.act(async () => f.render())
  assert.equal(node.querySelector('[role="alert"]'), null, '完成通知移除旧错误')
})

for (const mediaStatus of ['failed', 'running'] as const) test(`recovering an unconfirmed ${mediaStatus} video queries the clicked task without changing selection or requiring new-generation settings`, async t => {
  const f = await setup(t, { mediaStatus, mediaError: mediaStatus === 'failed' ? 'media_video_generation_unknown:task_id=original' : undefined })
  const production = f.note.production!
  production.jobs.unshift({ id: 'other-video', kind: 'video', title: '其他片段', nodeId: 'other-node', status: 'pending', dependsOn: [] })
  production.selectedVideoJobId = 'other-video'
  production.jobs.push({ inputContent: 'source', id: 'script', kind: 'script', title: '剧本', nodeId: 'root', status: 'completed', dependsOn: [] })
  production.source.content = '修改前的剧本'
  const job = production.jobs.find(job => job.id === 'last-video')!
  job.submitted = { kind: 'video', nodeId: 'video', prompt: '原任务正文', model: 'video-model', mode: 'text_to_video', parameters: { duration_seconds: 5 }, references: [] }
  const original = structuredClone(job)
  delete production.videoSettings
  await React.act(async () => f.render())
  const button = f.container.querySelector<HTMLButtonElement>('[data-canvas-node="video"] .design-video-generation-feedback button')!
  assert.equal(button.disabled, false)
  await React.act(async () => { button.click(); button.click() })
  assert.deepEqual(f.productionCalls, [], '查询入口不修改片段选择或旧编排状态')
  assert.equal(production.selectedVideoJobId, 'other-video')
  assert.deepEqual(job, original, '恢复入口不改写已提交请求或重新授权生成')
  assert.equal(f.prompts.length, 1)
  assert.match(f.prompts[0]!, /root_id="root".*job_id="last-video"/)
  assert.match(f.prompts[0]!, /resume_task查询原请求.*不POST新请求、不自动重试失败任务/)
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
  assert.match(f.requests[0]!, /resume_task\(node_id\)查询原任务/)
  assert.deepEqual(f.productionCalls, [])
  assert.deepEqual(f.prompts, [])
  assert.deepEqual(production, before)
})

test('original task recovery does not require or persist a segment selection', async t => {
  const f = await setup(t, { mediaStatus: 'running' })
  f.note.production!.selectedVideoJobId = undefined
  f.state.production = async (sessionId: string, request: any) => {
    f.productionCalls.push({ sessionId, ...request })
    return f.state.documents[sessionId]
  }
  const button = f.container.querySelector<HTMLButtonElement>('[data-canvas-node="video"] .design-video-generation-feedback button')!
  await React.act(async () => button.click())
  assert.equal(f.productionCalls.length, 0)
  assert.equal(f.prompts.length, 1)
  assert.match(f.prompts[0]!, /recovery.submitted_tasks.*resume_task/)
  assert.equal(f.note.production!.selectedVideoJobId, undefined)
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
