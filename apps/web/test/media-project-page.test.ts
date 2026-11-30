/**
 * [INPUT]: 依赖媒体工程页面、设计服务替身与浏览器交互环境。
 * [OUTPUT]: 验证路由、草稿、后台导出及本机画布导入。
 * [POS]: 工程页面回归；远程上传边界由媒体导出与上传协调器测试覆盖。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
import { before, test } from 'node:test'
import assert from 'node:assert/strict'
import { createRequire } from 'node:module'
import { readFileSync } from 'node:fs'
import * as React from 'react'
import type { MediaProjectCanvasNode, MediaProjectTrack } from '@monkeyai/protocol'
import { createSourceLoader, initTestI18n } from './helpers/load-source.ts'
import { createMarkdownDom } from './helpers/markdown-dom.ts'

before(async () => { await initTestI18n('zh-CN') })

const project: MediaProjectCanvasNode = { id: 'project', type: 'media-project', projectKind: 'video', title: '雨夜短片', x: 0, y: 0, width: 640, height: 360, zIndex: 1, durationMs: 0, tracks: [] }

async function setup(t: test.TestContext, nodes = [project], canvasError = '', options: { cached?: 'view' | 'summary'; deferLoad?: boolean; deferDesign?: boolean; designError?: string; exportBlob?: Blob; encodeGate?: Promise<void> } = {}) {
  const dom = createMarkdownDom()
  const require = createRequire(import.meta.url)
  const { create } = require('zustand')
  const { createMemoryRouter, RouterProvider } = require('react-router')
  const { createRoot } = require('react-dom/client')
  window.HTMLMediaElement.prototype.pause = function () {}
  const opens: string[] = []
  const loads: string[] = []
  const designRequests: string[] = []
  const design = { localDesignPath: '.monkeyai/design/s' }
  let resolveLoad!: () => void
  let resolveDesign!: () => void
  const loadGate = options.deferLoad ? new Promise<void>(resolve => { resolveLoad = resolve }) : Promise.resolve()
  const designGate = options.deferDesign ? new Promise<void>(resolve => { resolveDesign = resolve }) : Promise.resolve()
  const saves: Array<{ sessionId: string; operation: any }> = []
  const imports: Array<{ sessionId: string; kind: string; input: any; options?: { select?: boolean } }> = []
  let exportSignal: AbortSignal | undefined
  const uploads: Array<{ action: string; bytes?: number; offset?: number; chunkBytes?: number }> = []
  let failSave = false
  let notifications: any
  let unsubscribed = 0
  const useSessions = create(() => ({ ready: true, sessions: options.cached === 'summary' ? [{ id: 's', design }] : [], views: options.cached === 'view' ? { s: { id: 's', design } } : {}, open: async (id: string) => {
    opens.push(id)
    useSessions.setState({ views: { [id]: { id, design: { localDesignPath: '.monkeyai/design/s' } } } })
  }, applyDesign() {}, reloadDesign() {} }))
  // 读画布会把生成、拆分等操作级失败也写进 errors，这里照实模拟，验证它们不拦页面。
  const useDesignCanvas = create(() => ({ documents: options.cached ? { s: { nodes: structuredClone(nodes) } } : {}, errors: {}, load: async (id: string) => {
    loads.push(id)
    await loadGate
    useDesignCanvas.setState({ documents: { [id]: { nodes: structuredClone(nodes) } }, ...(canvasError ? { errors: { [id]: canvasError } } : {}) })
  }, apply: async (sessionId: string, operation: any) => {
    saves.push({ sessionId, operation })
    if (failSave) throw new Error('保存失败，请重试')
    const document = useDesignCanvas.getState().documents[sessionId]
    useDesignCanvas.setState({ documents: { [sessionId]: { nodes: document.nodes.map((node: any) => node.id === operation.nodeId ? { ...node, ...operation.patch } : node) } } })
  }, importVideo: async (sessionId: string, input: any, options?: { select?: boolean }) => { imports.push({ sessionId, kind: 'video', input, options }); return 'result-video' }, importAudio: async (sessionId: string, input: any, options?: { select?: boolean }) => { imports.push({ sessionId, kind: 'audio', input, options }); return 'result-audio' }, changed() {}, activityChanged() {}, juryChanged() {}, resync: async () => {} }))
  const wrapper = ({ children }: any) => React.createElement('div', null, children)
  // 路由阻止逻辑使用真实 router，确认框只替换已有 UI 库的渲染。
  const loader = createSourceLoader({
    '@hugeicons/react': { HugeiconsIcon: () => null },
    '@hugeicons/core-free-icons': {},
    '@/features/sessions/store': { useSessions },
    '@/entities/design-canvas/store': { useDesignCanvas },
    '@/services/design': { uploadRemoteDesignMedia: async () => null,
      designCall: async (tool: string, args: any) => {
        const { sessionId } = args
        if (tool === 'canvas_export_upload') {
          assert.notEqual(args.action, 'append', '媒体内容不能回退到 Base64 工具调用')
          uploads.push({ action: args.action, bytes: args.bytes })
          return args.action === 'begin' ? { uploadId: 'export-upload' } : {}
        }
        assert.equal(tool, 'design_state')
        designRequests.push(sessionId)
        await designGate
        if (options.designError) throw new Error(options.designError)
        return design
      },
      designUploadChunk: async (sessionId: string, uploadId: string, offset: number, chunk: Blob, signal: AbortSignal) => {
        assert.equal(sessionId, 's'); assert.equal(uploadId, 'export-upload')
        signal.throwIfAborted()
        uploads.push({ action: 'binary', offset, chunkBytes: chunk.size })
      },
      onDesignNotification: (handlers: any) => { notifications = handlers; return () => { unsubscribed++ } },
    },
    '@/services/acp': { connect: async () => ({ request: async () => ({ url: '' }) }) },
    './AudioNodeContent': { AudioClipWaveform: () => null },
    './media-project-export': {
      exportMediaProjectVideo: async (...args: any[]) => { exportSignal = args[4].signal; await options.encodeGate; return options.exportBlob ?? new Blob(['encoded'], { type: 'video/mp4' }) },
      exportMediaProjectWav: async (...args: any[]) => { exportSignal = args[3].signal; await options.encodeGate; return options.exportBlob ?? new Blob(['encoded'], { type: 'audio/wav' }) },
    },
    'sonner': { toast: { success() {} } },
    '@monkeyai/ui/components/alert-dialog': {
      AlertDialog: ({ open, children, onOpenChange }: any) => open ? React.createElement('div', { role: 'alertdialog' }, children, React.createElement('button', { 'data-cancel': true, onClick: () => onOpenChange(false) }, '继续编辑')) : null,
      AlertDialogContent: wrapper, AlertDialogHeader: wrapper, AlertDialogFooter: wrapper,
      AlertDialogTitle: wrapper, AlertDialogDescription: wrapper, AlertDialogCancel: () => null,
      AlertDialogAction: ({ children, onClick }: any) => React.createElement('button', { onClick, 'data-discard': true }, children),
    },
  })
  const { MediaProjectPage } = loader.load(loader.source('pages/MediaProjectPage.tsx'))
  const router = createMemoryRouter([
    { path: '/sessions/:id', element: React.createElement('main', { 'data-canvas-page': true }, '画布') },
    { path: '/sessions/:id/media-projects/:nodeId', element: React.createElement(MediaProjectPage) },
  ], { initialEntries: ['/sessions/s', '/sessions/s/media-projects/project'] })
  const container = document.createElement('div')
  document.body.append(container)
  const root = createRoot(container)
  t.after(async () => { await React.act(async () => root.unmount()); router.dispose(); dom.close() })
  await React.act(async () => root.render(React.createElement(RouterProvider, { router })))
  const click = async (selector: string) => React.act(async () => container.querySelector<HTMLButtonElement>(selector)!.click())
  const addTextClip = async (preset = '添加文本') => {
    const text = [...container.querySelectorAll<HTMLButtonElement>('.media-project-library-tools button')].find(button => button.textContent === '文字')!
    await React.act(async () => text.click())
    const button = [...container.querySelectorAll<HTMLButtonElement>('.media-project-text-preset')].find(item => item.textContent === preset)!
    await React.act(async () => button.click())
  }
  const save = async () => {
    const button = [...container.querySelectorAll<HTMLButtonElement>('.media-project-topbar-actions button')].find(button => button.textContent === '保存')!
    await React.act(async () => button.click())
  }
  const exportJobs = loader.load(loader.source('features/design-canvas/media-project-export-jobs.ts')).useMediaProjectExportJobs as typeof import('../src/features/design-canvas/media-project-export-jobs.ts').useMediaProjectExportJobs
  return { container, router, opens, loads, designRequests, saves, imports, uploads, exportJobs, exportSignal: () => exportSignal, addTextClip, click, save, notifications, finishLoad: async () => React.act(async () => resolveLoad()), finishDesign: async () => React.act(async () => resolveDesign()), failSave: (value: boolean) => { failSave = value }, unsubscribed: () => unsubscribed }
}

test('media project route is outside AppShell and the canvas contains no editor dialog', () => {
  const router = readFileSync(new URL('../src/app/router.tsx', import.meta.url), 'utf8')
  assert.match(router, /children: \[\s*\{ path: '\/sessions\/:id\/media-projects\/:nodeId', element: <MediaProjectPage/)
  const canvas = readFileSync(new URL('../src/features/design-canvas/DesignCanvas.tsx', import.meta.url), 'utf8')
  assert.doesNotMatch(canvas, /MediaProjectTimelineDialog|setMediaProjectId|<MediaProjectEditor/)
  assert.match(canvas, /onOpenMediaProject\?\.\(project.id\)/)
})

test('direct editor route loads its session, protects drafts and saves without leaving the page', async t => {
  const ui = await setup(t)
  assert.deepEqual(ui.opens, [], '工程页面不读取无关的聊天历史')
  assert.deepEqual(ui.loads, ['s'])
  assert.deepEqual(ui.designRequests, ['s'])
  assert.ok(ui.container.querySelector('.media-project-editor'))
  assert.equal(ui.container.querySelector('.design-canvas-viewport'), null)
  assert.equal(typeof ui.notifications.canvasChanged, 'function')
  await ui.addTextClip()
  const unload = new window.Event('beforeunload', { cancelable: true })
  window.dispatchEvent(unload)
  assert.equal(unload.defaultPrevented, true)
  await React.act(async () => ui.router.navigate(-1))
  assert.ok(ui.container.querySelector('[role="alertdialog"]'), '浏览器后退同样保护草稿')
  await ui.click('[data-cancel]')
  assert.equal(ui.router.state.location.pathname, '/sessions/s/media-projects/project')
  ui.failSave(true)
  await ui.save()
  assert.match(ui.container.querySelector('[role="alert"]')!.textContent!, /保存失败/)
  assert.ok(ui.container.querySelector('.media-project-clip'), '保存失败保留草稿')
  ui.failSave(false)
  await ui.save()
  assert.equal(ui.router.state.location.pathname, '/sessions/s/media-projects/project', '保存后仍在编辑器')
  assert.equal(ui.saves.at(-1)!.sessionId, 's')
  const saved = ui.saves.at(-1)!.operation
  assert.equal(saved.nodeId, 'project')
  assert.equal(saved.patch.durationMs, 3000)
  assert.equal((saved.patch.tracks as MediaProjectTrack[])[0].clips[0].kind, 'text')
  assert.deepEqual([saved.patch.width, saved.patch.height], [640, 360], '工程尺寸跟着保存一起写回节点：读数是什么就存什么')
  const afterSave = new window.Event('beforeunload', { cancelable: true })
  window.dispatchEvent(afterSave)
  assert.equal(afterSave.defaultPrevented, false)
  await ui.click('.media-project-back-button')
  assert.ok(ui.container.querySelector('[data-canvas-page]'))
  assert.equal(ui.unsubscribed(), 1)
})

test('failed generations and other canvas operation errors still open the project', async t => {
  const ui = await setup(t, [project], 'media_video_generation_unknown:provider_poll_timeout')
  assert.ok(ui.container.querySelector('.media-project-editor'), '生成失败不该挡住建好的工程')
  assert.equal(ui.container.querySelector('.media-project-page-state'), null)
  assert.equal(ui.container.querySelector('[role="alert"]'), null)
})

test('discarding drafts returns to the canvas without persisting them', async t => {
  const ui = await setup(t)
  await ui.addTextClip()
  await ui.click('.media-project-back-button')
  assert.ok(ui.container.querySelector('[role="alertdialog"]'))
  await ui.click('[data-discard]')
  assert.equal(ui.router.state.location.pathname, '/sessions/s')
  assert.deepEqual(ui.saves, [])
})

test('missing project shows an error and a working return to canvas', async t => {
  const ui = await setup(t, [])
  assert.match(ui.container.querySelector('[role="alert"]')!.textContent!, /不存在/)
  await ui.click('.media-project-page-state button')
  assert.equal(ui.router.state.location.pathname, '/sessions/s')
})

for (const cached of ['view', 'summary'] as const) {
  test(`cached ${cached} opens the editor before background requests finish`, async t => {
    const ui = await setup(t, [project], '', { cached, deferLoad: true, deferDesign: true })
    assert.ok(ui.container.querySelector('.media-project-editor'))
    assert.equal(ui.container.querySelector('.media-project-page-state'), null)
    assert.deepEqual(ui.opens, [])
    await ui.addTextClip()
    await ui.finishLoad()
    await ui.finishDesign()
    assert.ok(ui.container.querySelector('.media-project-clip'), '后台刷新不清掉已开始编辑的草稿')
  })
}

test('cold editor loads canvas and design state in parallel without chat history', async t => {
  const ui = await setup(t, [project], '', { deferLoad: true, deferDesign: true })
  assert.deepEqual(ui.loads, ['s'], '设计状态尚未返回时已开始读取画布')
  assert.deepEqual(ui.designRequests, ['s'])
  assert.deepEqual(ui.opens, [])
  assert.match(ui.container.querySelector('[role="status"]')!.textContent!, /正在打开/)
  await ui.finishDesign()
  assert.equal(ui.container.querySelector('.media-project-editor'), null)
  await ui.finishLoad()
  assert.ok(ui.container.querySelector('.media-project-editor'))
})

test('failed background refresh does not hide the cached editor', async t => {
  const ui = await setup(t, [project], '', { cached: 'view', designError: '设计服务暂不可用' })
  assert.ok(ui.container.querySelector('.media-project-editor'))
  assert.equal(ui.container.querySelector('.media-project-page-state'), null)
})

test('cold design state failure shows its reason instead of an endless loading screen', async t => {
  const ui = await setup(t, [project], '', { designError: '设计服务暂不可用' })
  assert.match(ui.container.querySelector('[role="alert"]')!.textContent!, /设计服务暂不可用/)
})

test('画布导出实际导入合成视频，继承分组并保留原工程草稿', async t => {
  const ui = await setup(t, [{ ...project, groupId: 'group', x: 100, y: 200 }])
  await ui.addTextClip()
  const clickLabel = async (label: string) => {
    const button = [...document.querySelectorAll<HTMLButtonElement>('button')].find(button => button.textContent === label || button.querySelector('strong')?.textContent === label)!
    assert.ok(button, label)
    await React.act(async () => button.click())
  }
  await clickLabel('导出'); await clickLabel('导出到画布'); await clickLabel('720p 快速')
  assert.equal(ui.imports.length, 1)
  assert.deepEqual(ui.imports[0], { sessionId: 's', kind: 'video', options: { select: false }, input: {
    name: '雨夜短片.mp4', uploadId: 'export-upload', groupId: 'group', x: 836, y: 200, width: 1280, height: 720, durationMs: 3000,
  } })
  assert.equal(ui.saves.length, 0, '不能用保存工程冒充导出文件')
  assert.ok(ui.container.querySelector('.media-project-clip'), '未保存的草稿仍在')
  assert.equal(ui.router.state.location.pathname, '/sessions/s/media-projects/project')
})

for (const format of ['mp4', 'wav'] as const) test(`超过 30 MiB 的 ${format} 从工程页面分块导出到画布，不提示手动降低码率`, async t => {
  const blob = new Blob([new Uint8Array(31 * 1024 * 1024)], { type: format === 'mp4' ? 'video/mp4' : 'audio/wav' })
  const ui = await setup(t, [project], '', { exportBlob: blob })
  await ui.addTextClip()
  for (const label of ['导出', '导出到画布', format === 'mp4' ? '1080p 标准' : '仅音频（WAV）']) {
    const button = [...document.querySelectorAll<HTMLButtonElement>('button')].find(button => button.textContent === label || button.querySelector('strong')?.textContent === label)!
    assert.ok(button, label)
    await React.act(async () => button.click())
  }
  assert.equal(ui.imports.length, 1)
  assert.equal(ui.imports[0]!.kind, format === 'mp4' ? 'video' : 'audio')
  assert.equal(ui.imports[0]!.input.uploadId, 'export-upload')
  assert.equal(ui.imports[0]!.input.dataUrl, undefined)
  assert.equal(ui.uploads[0]!.bytes, blob.size)
  const chunks = ui.uploads.filter(call => call.action === 'binary')
  assert.ok(chunks.length > 1)
  assert.equal(chunks.reduce((sum, chunk) => sum + chunk.chunkBytes!, 0), blob.size)
  assert.equal(ui.container.querySelector('[role="alert"]'), null)
  assert.equal(ui.saves.length, 0)
})

test('返回画布不取消导出，后台完成导入不抢选区；关闭应用仍提示进行中的任务', async t => {
  let finish!: () => void
  const gate = new Promise<void>(resolve => { finish = resolve })
  const ready: MediaProjectCanvasNode = { ...project, durationMs: 1000, tracks: [{ id: 'v', name: '视频', kind: 'video', clips: [{ id: 'i', kind: 'image', source: 'frame.png', startMs: 0, durationMs: 1000 }] }] }
  const ui = await setup(t, [ready], '', { encodeGate: gate })
  t.after(finish)
  for (const label of ['导出', '导出到画布', '720p 快速']) {
    const button = [...document.querySelectorAll<HTMLButtonElement>('button')].find(button => button.getAttribute('aria-label') === label || button.textContent === label || button.querySelector('strong')?.textContent === label)!
    assert.ok(button, label)
    await React.act(async () => button.click())
  }
  await ui.click('[aria-label="返回画布"]')
  assert.equal(ui.router.state.location.pathname, '/sessions/s')
  assert.equal(ui.container.querySelector('[role="alertdialog"]'), null, '仅导出任务不能冒充未保存草稿阻止返回')
  assert.equal(ui.exportSignal()!.aborted, false)
  const pendingExit = new window.Event('beforeunload', { cancelable: true })
  window.dispatchEvent(pendingExit)
  assert.equal(pendingExit.defaultPrevented, true)
  await React.act(async () => { finish(); await gate })
  assert.equal(ui.imports.length, 1)
  assert.deepEqual(ui.imports[0]!.options, { select: false })
  const job = ui.exportJobs.getState().jobs[JSON.stringify(['s', 'project'])]!
  assert.equal(job.status, 'succeeded')
  assert.equal(job.resultNodeId, 'result-video')
  const finishedExit = new window.Event('beforeunload', { cancelable: true })
  window.dispatchEvent(finishedExit)
  assert.equal(finishedExit.defaultPrevented, false)
})
