/**
 * [INPUT]: 依赖真实导出状态组件、任务 store 与宿主替身。
 * [OUTPUT]: 验证进度、重试、结果定位和远程窗口的本机操作边界。
 * [POS]: 画布导出状态交互回归。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
import assert from 'node:assert/strict'
import { before, test } from 'node:test'
import { createRequire } from 'node:module'
import * as React from 'react'
import type { MediaProjectExportJob } from '../src/features/design-canvas/media-project-export-jobs.ts'
import { DESKTOP_LOCALES } from '@monkeyai/protocol/desktop-locale'
import { createSourceLoader, initTestI18n } from './helpers/load-source.ts'
import { createMarkdownDom } from './helpers/markdown-dom.ts'

let language: Awaited<ReturnType<typeof initTestI18n>>
before(async () => { language = await initTestI18n(...DESKTOP_LOCALES.map(locale => locale.value)) })

async function setup(t: test.TestContext, width = 640, remote = false) {
  const dom = createMarkdownDom(), actions: string[] = []
  let canvasPresses = 0
  const proxy: Record<string, unknown> = {}
  const loader = createSourceLoader({
    '@hugeicons/react': { HugeiconsIcon: () => null }, '@hugeicons/core-free-icons': {},
    '@/services/host': { windowTarget: () => remote ? { transport: 'relay' } : null, host: { kind: 'electron', revealInFolder: async (path: string) => { actions.push(path) } } },
    '@/services/acp': { connect: async () => ({ request: async () => ({ url: 'frame.png' }) }) },
    '@/shared/notify-error': { notifyError: (error: Error) => { throw error } },
    './media-project-export': {},
    './media-project-export-jobs': proxy,
  })
  const api = loader.load(loader.source('features/design-canvas/media-project-export-jobs.ts')) as typeof import('../src/features/design-canvas/media-project-export-jobs.ts')
  Object.assign(proxy, api, { cancelMediaProjectExport: () => actions.push('cancel'), retryMediaProjectExport: () => actions.push('retry'), dismissMediaProjectExport: () => actions.push('dismiss') })
  const { MediaProjectExportStatus } = loader.load(loader.source('features/design-canvas/MediaProjectExportStatus.tsx')) as typeof import('../src/features/design-canvas/MediaProjectExportStatus.tsx')
  const host = document.createElement('div'); document.body.append(host)
  const { createRoot } = createRequire(import.meta.url)('react-dom/client'), root = createRoot(host)
  t.after(async () => { await React.act(async () => root.unmount()); dom.close() })
  await React.act(async () => root.render(React.createElement('div', { 'data-canvas-node': 'p', onPointerDown: () => { canvasPresses++ } }, React.createElement('div', { className: 'media-project-node-heading' }, React.createElement(MediaProjectExportStatus, { sessionId: 's', nodeId: 'p', availableWidth: width, onLocateResult: (id: string) => actions.push(id) })), React.createElement('div', { className: 'media-project-player' }, '预览画面'))))
  const base: MediaProjectExportJob = { id: 'job', sessionId: 's', nodeId: 'p', projectKind: 'video', title: '雨夜短片', destination: 'canvas', format: 'mp4', width: 1920, height: 1080, status: 'running', progress: { phase: 'rendering', progress: .67 } }
  const setJob = async (patch: Partial<MediaProjectExportJob> = {}) => React.act(async () => api.useMediaProjectExportJobs.setState({ jobs: { [api.mediaProjectExportKey('s', 'p')]: { ...base, ...patch } } }))
  const click = async (text: string) => {
    const target = [...document.querySelectorAll<HTMLElement>('button,[role="menuitem"]')].find(element => element.textContent === text || element.getAttribute('aria-label')?.includes(text))!
    assert.ok(target, text); await React.act(async () => target.click())
  }
  return { host, actions, setJob, click, loader, root, canvasPresses: () => canvasPresses }
}

test('export status is outside the player with a separate progress label and isolated interactions', async t => {
  const h = await setup(t)
  assert.equal(h.host.querySelector('.media-project-export-status'), null)
  await h.setJob()
  const status = h.host.querySelector<HTMLElement>('.media-project-export-status')!
  assert.ok(status.closest('.media-project-node-heading'))
  assert.equal(status.closest('.media-project-player'), null)
  assert.match(status.textContent!, /正在导出67%/)
  assert.equal(status.querySelector('[role="progressbar"]')!.getAttribute('aria-valuenow'), '67')
  await React.act(async () => status.querySelector('button')!.dispatchEvent(new window.MouseEvent('pointerdown', { bubbles: true })))
  assert.equal(h.canvasPresses(), 0)
  await h.click('查看导出任务')
  assert.match(document.body.textContent!, /MP4 · 1920 × 1080 · 导出到画布/)
  await h.click('取消导出')
  assert.deepEqual(h.actions, ['cancel'])
})

test('small containers collapse the title without covering the preview', async t => {
  const h = await setup(t, 90)
  await h.setJob()
  assert.ok(h.host.querySelector('.media-project-export-status.is-compact.is-tiny'))
  assert.equal(h.host.querySelector('.media-project-player')!.textContent, '预览画面')
  assert.equal(h.host.querySelector('[role="progressbar"]')!.getAttribute('aria-valuetext'), '正在导出 67%')
})

test('background progress does not remount the player or interrupt its automatic hover preview', async t => {
  const h = await setup(t)
  t.mock.method(globalThis, 'requestAnimationFrame', () => 0)
  const { MediaProjectNodeContent } = h.loader.load(h.loader.source('features/design-canvas/MediaProjectTools.tsx')) as typeof import('../src/features/design-canvas/MediaProjectTools.tsx')
  const { MediaProjectExportStatus } = h.loader.load(h.loader.source('features/design-canvas/MediaProjectExportStatus.tsx')) as typeof import('../src/features/design-canvas/MediaProjectExportStatus.tsx')
  const node: import('@monkeyai/protocol').MediaProjectCanvasNode = { id: 'p', type: 'media-project', projectKind: 'video', x: 0, y: 0, zIndex: 1, width: 640, height: 360, durationMs: 6000, tracks: [{ id: 'v', kind: 'video', name: '视频', clips: [{ id: 'i', kind: 'image', source: 'frame.png', startMs: 0, durationMs: 6000 }] }] }
  await React.act(async () => h.root.render(React.createElement('div', null,
    React.createElement('div', { className: 'media-project-node-heading' }, React.createElement(MediaProjectExportStatus, { sessionId: 's', nodeId: 'p', availableWidth: 640, onLocateResult() {} })),
    React.createElement(MediaProjectNodeContent, { sessionId: 's', designPath: 'd', node }),
  )))
  await h.setJob()
  const player = h.host.querySelector('.media-project-player')!
  await React.act(async () => { const event = new window.MouseEvent('pointerover', { bubbles: true }); Object.defineProperty(event, 'pointerType', { value: 'mouse' }); player.dispatchEvent(event) })
  assert.ok(player.querySelector('[aria-label="暂停媒体工程"]'))
  await h.setJob({ progress: { phase: 'rendering', progress: .81 } })
  assert.equal(h.host.querySelector('.media-project-player'), player)
  assert.ok(player.querySelector('[aria-label="暂停媒体工程"]'), '状态更新不能打断悬浮自动播放')
  assert.equal(h.host.querySelector('[role="progressbar"]')!.getAttribute('aria-valuenow'), '81')
})

test('write phase shows 98 percent and does not offer an ineffective cancellation', async t => {
  const h = await setup(t)
  await h.setJob({ writing: 'canvas', progress: { phase: 'encoding', progress: .98 } })
  await h.click('查看导出任务')
  const item = [...document.querySelectorAll<HTMLElement>('[role="menuitem"]')].find(item => item.textContent === '正在写入，请稍候')!
  assert.ok(item)
  assert.equal(item.getAttribute('aria-disabled'), 'true')
  assert.ok(!document.body.textContent!.includes('取消导出'))
})

test('failure keeps a readable cause and retry/dismiss actions', async t => {
  const h = await setup(t)
  await h.setJob({ status: 'failed', error: '磁盘空间不足' })
  assert.match(h.host.textContent!, /导出失败/)
  assert.equal(h.host.querySelector('[role="progressbar"]'), null)
  await h.click('查看导出任务')
  assert.equal(document.querySelector('[role="alert"]')!.textContent, '磁盘空间不足')
  await h.click('重试导出')
  assert.deepEqual(h.actions, ['retry'])
  await h.click('查看导出任务'); await h.click('关闭提示')
  assert.deepEqual(h.actions, ['retry', 'dismiss'])
})

test('completion provides explicit file and canvas result actions without auto-navigation', async t => {
  const h = await setup(t)
  await h.setJob({ status: 'succeeded', destination: 'local', completion: 'saved', filePath: '/tmp/export.mp4' })
  assert.deepEqual(h.actions, [])
  await h.click('查看导出任务'); await h.click('打开文件位置')
  assert.deepEqual(h.actions, ['/tmp/export.mp4'])
  await h.setJob({ status: 'succeeded', completion: 'added', resultNodeId: 'result' })
  await h.click('查看导出任务'); await h.click('定位导出结果')
  assert.deepEqual(h.actions, ['/tmp/export.mp4', 'result'])
})

test('remote windows omit the unavailable native reveal action after saving a local result', async t => {
  const h = await setup(t, 640, true)
  await h.setJob({ status: 'succeeded', destination: 'local', completion: 'saved', filePath: '/tmp/export.mp4' })
  await h.click('查看导出任务')
  assert.doesNotMatch(document.body.textContent ?? '', /打开文件位置/)
  assert.deepEqual(h.actions, [])
})

test('切换语言即时翻译同一个后台任务的进度和保存结果', async t => {
  const h = await setup(t)
  await h.setJob()
  const progress = h.host.querySelector('[role="progressbar"]')!
  try {
    await React.act(async () => { await language.changeLanguage('fr-FR') })
    assert.equal(progress.getAttribute('aria-label'), 'Progression de l’exportation des médias en arrière-plan')
    assert.equal(progress.getAttribute('aria-valuetext'), 'Exportation en cours ' + (.67).toLocaleString('fr-FR', { style: 'percent' }))
    await h.setJob({ status: 'succeeded', completion: 'downloading', destination: 'local' })
    assert.ok(h.host.textContent?.includes('Téléchargement lancé'))
    await React.act(async () => { await language.changeLanguage('ar') })
    assert.ok(h.host.textContent?.includes('بدأ تنزيل الملف'))
    assert.deepEqual(h.actions, [])
  } finally {
    await React.act(async () => { await language.changeLanguage('zh-CN') })
  }
})

test('同一个读取失败的片段在十语中保留原文件名和 HTTP 状态，切换语言不会重试', async t => {
  const h = await setup(t)
  const name = 'Café 🎬 · لقطة (07).webm'
  await h.setJob({ status: 'failed', errorKey: 'mediaExport.errors.readClip', errorValues: { name, status: 404 } })
  await h.click('查看导出任务')
  const notices = new Set()
  try {
    for (const { value } of DESKTOP_LOCALES) {
      await React.act(async () => { await language.changeLanguage(value) })
      const message = document.querySelector('[role="alert"]')?.textContent
      assert.ok(message, value)
      assert.ok(message.includes(name) && message.includes('HTTP 404'), value)
      assert.equal(h.host.querySelector('button')?.title, message)
      if (value === 'ar') assert.ok(message.includes('\u2068' + name + '\u2069'))
      notices.add(message)
    }
    assert.equal(notices.size, DESKTOP_LOCALES.length)
    assert.deepEqual(h.actions, [])
  } finally {
    await React.act(async () => { await language.changeLanguage('zh-CN') })
  }
})
