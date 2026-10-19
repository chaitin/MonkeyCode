import assert from 'node:assert/strict'
import test from 'node:test'
import * as React from 'react'
import type { TextCanvasNode } from '@monkeyai/protocol'
import { createMarkdownDom } from './helpers/markdown-dom.ts'
import { createSourceLoader } from './helpers/load-source.ts'

async function setup(t: { after(fn: () => Promise<void>): void }, options: { production?: boolean; running?: boolean; disabled?: boolean; fail?: boolean; mediaStatus?: 'failed' | 'running' | 'completed'; mediaError?: string } = {}) {
  const dom = createMarkdownDom()
  const { createRoot } = await import('react-dom/client')
  const note: TextCanvasNode = { id: 'root', type: 'text', title: '剧本 · EP001', content: '猫咪找到鱼', x: 0, y: 0, width: 400, height: 300, zIndex: 0, fontFamily: 'Arial', fontSize: 14, fontWeight: 400, color: '#111111', textAlign: 'left', lineHeight: 1.6, letterSpacing: 0, ...(options.production ? { production: { version: 1 as const, revision: 0, stage: 'script' as const, sealed: true, jobs: [{ id: 'script', kind: 'script' as const, title: '剧本', nodeId: 'script-output', status: 'pending' as const, dependsOn: [] }] } } : {}) }
  if (options.mediaStatus) {
    note.production = { version: 1, revision: 1, stage: 'film', sealed: true, jobs: [{ id: 'last-video', kind: 'video', title: '最后一镜', nodeId: 'video', status: options.mediaStatus, dependsOn: [], error: options.mediaError }] }
  }
  const prompts: string[] = [], opened: boolean[] = [], mutations: unknown[] = []
  const state: any = {
    documents: { s: { id: 'canvas', schemaVersion: 1, title: '制作', nodes: [note], createdAt: 1, updatedAt: 1 } },
    loading: {}, errors: {}, splitting: {}, processing: {}, generating: {}, selected: { s: { nodeIds: ['root'], focusedNodeId: 'root' } },
    load: async () => {}, apply: async (...args: unknown[]) => { mutations.push(args) }, select: () => {}, undo: async () => {}, redo: async () => {}, changed: () => {}, activityChanged: () => {}, juryChanged: () => {},
  }
  if (options.mediaStatus) state.documents.s.nodes.push({ id: 'video', type: 'video', empty: true, x: 500, y: 0, width: 640, height: 360, zIndex: 1 })
  const useDesignCanvas = Object.assign((selector: (value: any) => unknown) => selector(state), { getState: () => state })
  const loader = createSourceLoader({
    '@/entities/design-canvas/store': { useDesignCanvas },
    '@/services/acp': { connect: async () => ({ request: async () => ({ kind: 'unavailable' }) }) },
    '@/services/design': { onDesignNotification: () => () => {} },
    '@/features/sessions/store': { useSessions: { getState: () => ({ applyDesign() {}, reloadDesign() {} }) } },
    '@/services/host': { host: { browser: { onResearch: () => () => {}, onBuiltinVisibility: () => () => {}, reportBuiltinVisibility: async () => {} } } },
    '@/features/workspace/BrowserPane': { BrowserPane: () => React.createElement('div', { 'data-browser': true }, '浏览器内容') },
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
  const props = { sessionId: 's', cwd: '/workspace', designPath: '.monkeyai/design/s', agentRunning: Boolean(options.running), textWorkflowDisabled: Boolean(options.disabled), onOpenProduction: () => { opened.push(true) }, onSendTextPrompt: async (prompt: string) => { if (options.fail) throw new Error('发送失败'); prompts.push(prompt) } }
  const render = () => root.render(React.createElement('div', { className: 'design-session-body' },
    React.createElement(DesignSessionCanvas, { sessionId: 's', scope: { accountId: 'a', sessionId: 's' }, navigation: null }, React.createElement(DesignCanvas, props)),
    React.createElement('div', { className: 'design-session-chat' }, React.createElement(TaskProgress, { plan: [{ content: '剧本', status: 'in_progress' }, { content: '分镜', status: 'pending' }, { content: '成片', status: 'pending' }], running: props.agentRunning }), React.createElement('textarea', { 'aria-label': '聊天输入框', defaultValue: '保留我的草稿' }))))
  await React.act(async () => render())
  await dom.settle()
  return { container, prompts, opened, mutations, note, state, render }
}

test('clicking Make Video immediately sends the Agent request without a second start action or custom panel', async t => {
  const f = await setup(t)
  const button = [...f.container.querySelectorAll('button')].find(item => item.textContent === '制作视频')!
  assert.ok(button)
  await React.act(async () => button.click())
  assert.equal(f.prompts.length, 1)
  assert.match(f.prompts[0]!, /root_id="root"/)
  assert.match(f.prompts[0]!, /AskUserQuestion/)
  assert.match(f.prompts[0]!, /两个独立的强制用户确认点/)
  assert.match(f.prompts[0]!, /未确认剧本，不写视觉设定、整片计划或分镜/)
  assert.match(f.prompts[0]!, /未确认分镜，不准备成片任务或生成媒体/)
  assert.doesNotMatch(f.prompts[0]!, /不停在界面确认点/)
  assert.match(f.prompts[0]!, /media_models/)
  assert.doesNotMatch(f.prompts[0]!, /当前可用媒体目录|image_config|"video_config":/)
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
  const toggle = f.container.querySelector('.design-surface-switch button') as HTMLButtonElement
  await React.act(async () => toggle.click())
  assert.equal(f.container.querySelector('.task-progress')?.closest('[hidden]'), null)
  assert.equal(input.value, '保留我的草稿')
  await React.act(async () => toggle.click())
  const resume = [...f.container.querySelectorAll('button')].find(item => item.textContent === '继续制作')!
  await React.act(async () => resume.click())
  assert.equal(f.prompts.length, 1)
  assert.equal(f.container.querySelectorAll('.task-progress').length, 1)
})

for (const options of [{ running: true }, { disabled: true }]) test(`busy or unavailable sessions cannot start a second production: ${JSON.stringify(options)}`, async t => {
  const f = await setup(t, options)
  const button = [...f.container.querySelectorAll('button')].find(item => item.textContent === '制作视频')!
  assert.equal(button.disabled, true)
  await React.act(async () => button.click())
  assert.equal(f.prompts.length, 0)
})

test('send failure preserves the original document and does not create guessed settings or paid tasks', async t => {
  const f = await setup(t, { fail: true })
  const button = [...f.container.querySelectorAll('button')].find(item => item.textContent === '制作视频')!
  await React.act(async () => button.click())
  assert.equal(f.note.content, '猫咪找到鱼')
  assert.equal(f.note.production, undefined)
  assert.equal(f.mutations.length, 0)
  assert.equal(f.prompts.length, 0)
  assert.equal(button.disabled, false)
})

test('production video failure is displayed without a local generation task and continues through the production root', async t => {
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
  assert.deepEqual(f.mutations, [], '不从容器直接调用自由生成或绕过制作授权')

  f.note.production!.jobs[0]!.status = 'completed'
  delete f.note.production!.jobs[0]!.error
  await React.act(async () => f.render())
  assert.equal(node.querySelector('[role="alert"]'), null, '完成通知移除旧错误')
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
