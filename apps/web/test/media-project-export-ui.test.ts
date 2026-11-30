/**
 * [INPUT]: 依赖媒体导出任务与门控的编码、保存回调。
 * [OUTPUT]: 检验本地和画布导出从菜单、编码设置到真实任务结果的交互。
 * [POS]: 渲染端媒体工程导出回归。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
import { before, test, type TestContext } from 'node:test'
import assert from 'node:assert/strict'
import { createRequire } from 'node:module'
import * as React from 'react'
import type { MediaProjectCanvasNode } from '@monkeyai/protocol'
import type { MediaProjectExportChoice } from '../src/features/design-canvas/MediaProjectExportDialog.tsx'
import type { MediaProjectExportProgress } from '../src/features/design-canvas/media-project-export.ts'
import { createSourceLoader, initTestI18n } from './helpers/load-source.ts'
import { createMarkdownDom } from './helpers/markdown-dom.ts'

before(async () => { await initTestI18n('zh-CN') })

async function setup(t: TestContext, node?: MediaProjectCanvasNode, options: { importGate?: Promise<void>; importError?: string; encodeGate?: Promise<void>; saveGate?: Promise<void>; saveError?: string; saveCanceled?: boolean } = {}) {
  const dom = createMarkdownDom()
  window.HTMLMediaElement.prototype.pause = function () {}
  const calls: Array<{ destination: string; choice: MediaProjectExportChoice; blob?: Blob }> = []
  let saved = 0, closed = 0
  let reportProgress: ((value: MediaProjectExportProgress) => void) | undefined
  let exportSignal: AbortSignal | undefined
  const loader = createSourceLoader({
    '@hugeicons/react': { HugeiconsIcon: () => null }, '@hugeicons/core-free-icons': {},
    '@/services/acp': { connect: async () => ({ request: async () => ({ url: 'asset.png' }) }) },
    './AudioNodeContent': { AudioClipWaveform: () => null },
    './media-project-export': {
      exportMediaProjectVideo: async (_session: string, _path: string, _node: unknown, format: 'mp4' | 'webm', exportOptions: { settings: MediaProjectExportChoice['settings']; signal: AbortSignal; onProgress(value: MediaProjectExportProgress): void }) => {
        reportProgress = exportOptions.onProgress
        exportSignal = exportOptions.signal
        await options.encodeGate
        exportOptions.onProgress({ phase: 'encoding', progress: 1 })
        calls.push({ destination: 'encode', choice: { format, settings: exportOptions.settings } }); return new Blob(['encoded'], { type: `video/${format}` })
      },
      exportMediaProjectWav: async () => new Blob(['audio'], { type: 'audio/wav' }),
      downloadMediaProject: async (blob: Blob, _title: string, format: MediaProjectExportChoice['format']) => {
        await options.saveGate
        if (options.saveError) throw new Error(options.saveError)
        if (options.saveCanceled) return { saved: false }
        calls.push({ destination: 'local', choice: { format }, blob })
        return { saved: true, path: '/Desktop/export.mp4' }
      },
    },
  })
  const { MediaProjectEditor, MediaProjectNodeContent } = loader.load(loader.source('features/design-canvas/MediaProjectTools.tsx')) as typeof import('../src/features/design-canvas/MediaProjectTools.tsx')
  const { createRoot } = createRequire(import.meta.url)('react-dom/client')
  const host = document.createElement('div'); document.body.append(host)
  const root = createRoot(host)
  t.after(async () => { await React.act(async () => root.unmount()); dom.close() })
  const project: MediaProjectCanvasNode = node ?? { id: 'p', type: 'media-project', projectKind: 'video', width: 640, height: 360, x: 0, y: 0, zIndex: 0, durationMs: 1000, tracks: [{ id: 'v', kind: 'video', name: '视频', clips: [{ id: 'image', kind: 'image', source: 'image.png', startMs: 0, durationMs: 1000 }] }] }
  const render = async (compact = false) => {
    await React.act(async () => root.render(compact ? React.createElement(MediaProjectNodeContent, { sessionId: 's', designPath: 'd', node: project }) : React.createElement(MediaProjectEditor, {
      sessionId: 's', designPath: 'd', node: project, nodes: [], onClose() { closed++ }, onConfirm() { saved++ },
      async onExportToCanvas(blob, format, size) { await options.importGate; if (options.importError) throw new Error(options.importError); calls.push({ destination: 'canvas', choice: { format, settings: { ...size, frameRate: 30, bitrate: 8_000_000, codec: 'avc', audioBitrate: 192_000 } }, blob }) },
    })))
  }
  const click = async (label: string) => {
    const button = [...document.querySelectorAll<HTMLButtonElement>('button')].find(button => button.getAttribute('aria-label') === label || button.textContent?.trim() === label || button.querySelector('strong')?.textContent === label)
    assert.ok(button, label)
    await React.act(async () => button.click())
  }
  return { host, calls, project, render, click, settle: dom.settle, saved: () => saved, closed: () => closed, exportSignal: () => exportSignal, reportProgress: async (value: MediaProjectExportProgress) => { await React.act(async () => reportProgress?.(value)) } }
}

test('本地和画布导出提供相同预设，并复用同一编码设置', async t => {
  const h = await setup(t)
  await h.render()
  const labels = () => [...document.querySelectorAll('.media-project-export-submenu strong')].map(item => item.textContent)
  await h.click('导出'); await h.click('导出到本地')
  const local = labels()
  assert.deepEqual(local, ['720p 快速', '1080p 标准', '1080p 流畅', '4K 高画质', 'WebM', '仅音频（WAV）', '自定义导出…'])
  await h.click('720p 快速')
  await h.click('导出'); await h.click('导出到画布')
  assert.deepEqual(labels(), local)
  await h.click('720p 快速')
  const encoded = h.calls.filter(call => call.destination === 'encode')
  assert.deepEqual(encoded[0]!.choice, encoded[1]!.choice)
  assert.equal(encoded[0]!.choice.settings!.width, 1280)
  assert.equal(h.calls.find(call => call.destination === 'canvas')!.blob!.type, 'video/mp4')
  assert.equal(h.saved(), 0, '生成独立视频，不冒充保存工程')
  assert.equal(h.closed(), 0, '不关闭编辑器或丢弃未保存草稿')
})

test('导出菜单支持键盘定位、Escape 关闭和焦点恢复', async t => {
  const h = await setup(t)
  await h.render()
  const trigger = h.host.querySelector<HTMLButtonElement>('[aria-label="导出"]')!
  trigger.focus()
  await h.click('导出')
  await h.settle()
  const menu = document.querySelector<HTMLElement>('.media-project-export-menu')!
  assert.ok(menu)
  const items = [...menu.querySelectorAll<HTMLElement>('[role="menuitem"]')]
  const key = async (value: string) => {
    await React.act(async () => {
      const target = document.activeElement ?? menu
      target.dispatchEvent(new window.KeyboardEvent('keydown', { key: value, bubbles: true, cancelable: true }))
    })
    await h.settle()
  }
  await key('Home')
  assert.ok(document.activeElement === items[0], 'Home 聚焦第一个菜单项')
  await key('End')
  assert.ok(document.activeElement === items.at(-1), 'End 聚焦最后一个菜单项')
  await key('Escape')
  assert.equal(trigger.getAttribute('aria-expanded'), 'false')
  assert.ok(document.activeElement === trigger, 'Escape 恢复导出按钮焦点')
})

test('自定义导出保留目标，宽高按工程比例联动并提交实际编码参数', async t => {
  const h = await setup(t)
  await h.render()
  await h.click('导出'); await h.click('导出到画布'); await h.click('自定义导出…')
  assert.ok(document.body.textContent!.includes('自定义导出到画布'))
  assert.match(document.body.textContent!, /分块写入工作区，保留导出画质/)
  assert.doesNotMatch(document.body.textContent!, /30 MB|降低码率|导出到本地/)
  const input = document.querySelector<HTMLInputElement>('[aria-label="导出宽度"]')!
  const setter = Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, 'value')!.set!
  await React.act(async () => { setter.call(input, '960'); input.dispatchEvent(new window.Event('input', { bubbles: true })) })
  assert.equal(document.querySelector<HTMLInputElement>('[aria-label="导出高度"]')!.value, '540')
  await h.click('开始导出')
  assert.equal(h.calls[0]!.choice.settings!.width, 960)
  assert.equal(h.calls[0]!.choice.settings!.height, 540)
  assert.equal(h.calls.at(-1)!.destination, 'canvas')
})

test('编辑器与紧凑预览按工程尺寸等比缩放字号、字距和内边距', async t => {
  const node: MediaProjectCanvasNode = { id: 'p', type: 'media-project', projectKind: 'video', width: 1920, height: 1080, x: 0, y: 0, zIndex: 0, durationMs: 1000, tracks: [{ id: 'text', kind: 'text', name: '文字', clips: [{ id: 'title', kind: 'text', text: '标题', startMs: 0, durationMs: 1000, style: { fontFamily: 'Arial', fontSize: 200, fontWeight: 700, color: '#fff', textAlign: 'left', lineHeight: 1.2, letterSpacing: 8, x: .5, y: .5 } }] }] }
  const h = await setup(t, node)
  Object.defineProperties(window.HTMLElement.prototype, {
    clientWidth: { configurable: true, get() { return this.classList.contains('media-project-player-viewport') ? 480 : 0 } },
    clientHeight: { configurable: true, get() { return this.classList.contains('media-project-player-viewport') ? 270 : 0 } },
  })
  for (const compact of [false, true]) {
    await h.render(compact)
    const style = h.host.querySelector<HTMLElement>('.media-project-player-subtitle')!.style
    assert.equal(style.fontSize, '50px')
    assert.equal(style.letterSpacing, '2px')
    assert.equal(style.padding, '0.75px 2px')
  }
})

test('导出进度收进顶部操作区，阶段与百分比分离且取消仍生效', async t => {
  let finish!: () => void
  const gate = new Promise<void>(resolve => { finish = resolve })
  const h = await setup(t, undefined, { encodeGate: gate })
  t.after(finish)
  await h.render()
  await h.click('导出'); await h.click('导出到本地'); await h.click('720p 快速')
  const progress = h.host.querySelector<HTMLElement>('[role="progressbar"]')!
  assert.ok(progress.closest('.media-project-topbar-actions'))
  assert.equal(h.host.querySelector('.media-project-editor > .media-project-export-progress'), null)
  assert.equal(progress.getAttribute('aria-valuenow'), '0')
  assert.equal(progress.querySelector('.media-project-export-progress-label > span')!.textContent, '加载素材')
  for (const [phase, label, value] of [['loading', '加载素材', .18], ['mixing', '混合音频', .4], ['rendering', '渲染画面', .72], ['encoding', '编码文件', .96]] as const) {
    await h.reportProgress({ phase, progress: value })
    const percent = Math.round(value * .98 * 100)
    assert.equal(progress.getAttribute('aria-valuenow'), String(percent))
    assert.equal(progress.getAttribute('aria-valuetext'), `${label} ${percent}%`)
    assert.equal(progress.querySelector('.media-project-export-progress-label > span')!.textContent, label)
    assert.equal(progress.querySelector('strong')!.textContent, `${percent}%`)
    assert.equal(progress.querySelector<HTMLElement>('.media-project-export-progress-track > i')!.style.transform, `scaleX(${value * .98})`)
  }
  await h.click('取消导出')
  assert.equal(h.exportSignal()!.aborted, true)
  await React.act(async () => { finish(); await gate })
  assert.equal(h.host.querySelector('[role="progressbar"]'), null)
  assert.equal(h.host.querySelector('[role="alert"]'), null)
  assert.ok(!h.calls.some(call => call.destination === 'local'))
})

test('本地文件写入完成前保留98%保存状态，可返回但不能重复导出', async t => {
  let finish!: () => void
  const gate = new Promise<void>(resolve => { finish = resolve })
  const h = await setup(t, undefined, { saveGate: gate })
  t.after(finish)
  await h.render()
  await h.click('导出'); await h.click('导出到本地'); await h.click('720p 快速')
  const progress = h.host.querySelector('[role="progressbar"]')!
  assert.equal(progress.getAttribute('aria-valuenow'), '98')
  assert.equal(progress.getAttribute('aria-valuetext'), '保存文件 98%')
  assert.ok([...h.host.querySelectorAll('button')].find(button => button.textContent === '正在保存文件')!.disabled)
  assert.ok(!h.host.querySelector<HTMLButtonElement>('[aria-label="返回画布"]')!.disabled)
  assert.equal(h.host.querySelector('[aria-label="导出"]'), null)
  assert.deepEqual(h.calls.map(call => call.destination), ['encode'])
  await h.click('返回画布')
  assert.equal(h.closed(), 1)
  await h.render(true)
  assert.equal(h.exportSignal()!.aborted, false)
  await React.act(async () => { finish(); await gate })
  assert.equal(h.calls.at(-1)!.destination, 'local')
  await h.render()
  assert.equal(h.host.querySelector('[role="progressbar"]'), null)
})

test('本地文件写入失败提示实际错误，取消保存不当作成功或失败', async t => {
  for (const options of [{ saveError: '磁盘空间不足' }, { saveCanceled: true }]) {
    await t.test('saveError' in options ? '写入失败' : '用户取消', async t => {
      const h = await setup(t, undefined, options)
      await h.render()
      await h.click('导出'); await h.click('导出到本地'); await h.click('720p 快速')
      assert.equal(h.host.querySelector('[role="progressbar"]'), null)
      assert.equal(h.host.querySelector('[role="alert"]')?.textContent ?? null, options.saveError ?? null)
      assert.deepEqual(h.calls.map(call => call.destination), ['encode'])
      assert.equal(h.closed(), 0)
    })
  }
})

test('写入画布完成前停在98%，可以返回且不提供无法生效的取消操作', async t => {
  let finish!: () => void
  const gate = new Promise<void>(resolve => { finish = resolve })
  const h = await setup(t, undefined, { importGate: gate })
  t.after(finish)
  await h.render()
  await h.click('导出'); await h.click('导出到画布'); await h.click('720p 快速')
  assert.equal(h.host.querySelector('[role="progressbar"]')!.getAttribute('aria-valuenow'), '98')
  assert.equal(h.host.querySelector('[role="progressbar"]')!.getAttribute('aria-valuetext'), '写入画布 98%')
  const writing = [...h.host.querySelectorAll<HTMLButtonElement>('button')].find(button => button.textContent === '正在写入画布')!
  assert.ok(writing.disabled)
  assert.ok(!h.host.querySelector<HTMLButtonElement>('.media-project-back-button')!.disabled)
  await h.click('返回画布')
  await h.render(true)
  assert.equal(h.exportSignal()!.aborted, false)
  await React.act(async () => { finish(); await gate })
  assert.equal(h.host.querySelector('[role="progressbar"]'), null)
  assert.equal(h.calls.at(-1)!.destination, 'canvas')
})

test('写入画布失败明确报错且不冒充保存或下载成功', async t => {
  const h = await setup(t, undefined, { importError: '写入工作区失败：磁盘空间不足' })
  await h.render()
  await h.click('导出'); await h.click('导出到画布'); await h.click('720p 快速')
  assert.match(h.host.querySelector('[role="alert"]')!.textContent!, /磁盘空间不足/)
  assert.deepEqual(h.calls.map(call => call.destination), ['encode'])
  assert.equal(h.saved(), 0)
  assert.equal(h.host.querySelector('[role="progressbar"]'), null)
})

test('离开工程后继续编码，重新进入显示同一任务进度而不重复导出', async t => {
  let finish!: () => void
  const gate = new Promise<void>(resolve => { finish = resolve })
  const h = await setup(t, undefined, { encodeGate: gate })
  t.after(finish)
  await h.render()
  await h.click('导出'); await h.click('导出到本地'); await h.click('720p 快速')
  await h.reportProgress({ phase: 'rendering', progress: .5 })
  await h.click('返回画布')
  assert.equal(h.closed(), 1)
  await h.render(true)
  assert.equal(h.exportSignal()!.aborted, false)
  await h.render()
  assert.equal(h.host.querySelector('[role="progressbar"]')!.getAttribute('aria-valuenow'), '49')
  assert.equal(h.host.querySelector('[aria-label="导出"]'), null)
  await React.act(async () => { finish(); await gate })
  assert.equal(h.calls.filter(call => call.destination === 'encode').length, 1)
  assert.equal(h.calls.filter(call => call.destination === 'local').length, 1)
  assert.equal(h.host.querySelector('[role="progressbar"]'), null)
})
