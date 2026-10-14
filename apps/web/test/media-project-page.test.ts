import test from 'node:test'
import assert from 'node:assert/strict'
import { createRequire } from 'node:module'
import { readFileSync } from 'node:fs'
import * as React from 'react'
import type { MediaProjectCanvasNode, MediaProjectTrack } from '@monkeyai/protocol'
import { createSourceLoader } from './helpers/load-source.ts'
import { createMarkdownDom } from './helpers/markdown-dom.ts'

const project: MediaProjectCanvasNode = { id: 'project', type: 'media-project', projectKind: 'video', title: '雨夜短片', x: 0, y: 0, width: 640, height: 360, zIndex: 1, durationMs: 0, tracks: [] }

async function setup(t: test.TestContext, nodes = [project]) {
  const dom = createMarkdownDom()
  const require = createRequire(import.meta.url)
  const { create } = require('zustand')
  const { createMemoryRouter, RouterProvider } = require('react-router')
  const { createRoot } = require('react-dom/client')
  window.HTMLMediaElement.prototype.pause = function () {}
  const opens: string[] = []
  const saves: Array<{ sessionId: string; operation: any }> = []
  let failSave = false
  let notifications: any
  let unsubscribed = 0
  const useSessions = create(() => ({ ready: true, views: {}, open: async (id: string) => {
    opens.push(id)
    useSessions.setState({ views: { [id]: { id, design: { localDesignPath: '.monkeyai/design/s' } } } })
  }, applyDesign() {}, reloadDesign() {} }))
  const useDesignCanvas = create(() => ({ documents: {}, errors: {}, load: async (id: string) => {
    useDesignCanvas.setState({ documents: { [id]: { nodes: structuredClone(nodes) } } })
  }, apply: async (sessionId: string, operation: any) => {
    saves.push({ sessionId, operation })
    if (failSave) throw new Error('保存失败，请重试')
    const document = useDesignCanvas.getState().documents[sessionId]
    useDesignCanvas.setState({ documents: { [sessionId]: { nodes: document.nodes.map((node: any) => node.id === operation.nodeId ? { ...node, ...operation.patch } : node) } } })
  }, changed() {}, activityChanged() {}, juryChanged() {}, resync: async () => {} }))
  const wrapper = ({ children }: any) => React.createElement('div', null, children)
  // 路由阻止逻辑使用真实 router，确认框只替换已有 UI 库的渲染。
  const loader = createSourceLoader({
    '@/features/sessions/store': { useSessions },
    '@/entities/design-canvas/store': { useDesignCanvas },
    '@/services/design': { onDesignNotification: (handlers: any) => { notifications = handlers; return () => { unsubscribed++ } } },
    '@/services/acp': { connect: async () => ({ request: async () => ({ url: '' }) }) },
    './AudioNodeContent': { AudioClipWaveform: () => null },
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
  const addSubtitle = async () => {
    const text = [...container.querySelectorAll<HTMLButtonElement>('.media-project-library-tools button')].find(button => button.textContent === '文本')!
    await React.act(async () => text.click())
    await click('.media-project-text-preset')
  }
  const save = async () => {
    const button = [...container.querySelectorAll<HTMLButtonElement>('.media-project-topbar-actions button')].find(button => button.textContent === '保存工程')!
    await React.act(async () => button.click())
  }
  return { container, router, opens, saves, addSubtitle, click, save, notifications, failSave: (value: boolean) => { failSave = value }, unsubscribed: () => unsubscribed }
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
  assert.deepEqual(ui.opens, ['s'])
  assert.ok(ui.container.querySelector('.media-project-editor'))
  assert.equal(ui.container.querySelector('.design-canvas-viewport'), null)
  assert.equal(typeof ui.notifications.canvasChanged, 'function')
  await ui.addSubtitle()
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
  assert.equal(saved.patch.durationMs, 2000)
  assert.equal((saved.patch.tracks as MediaProjectTrack[])[0].clips[0].kind, 'text')
  const afterSave = new window.Event('beforeunload', { cancelable: true })
  window.dispatchEvent(afterSave)
  assert.equal(afterSave.defaultPrevented, false)
  await ui.click('.media-project-back-button')
  assert.ok(ui.container.querySelector('[data-canvas-page]'))
  assert.equal(ui.unsubscribed(), 1)
})

test('discarding drafts returns to the canvas without persisting them', async t => {
  const ui = await setup(t)
  await ui.addSubtitle()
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
