import test from 'node:test'
import assert from 'node:assert/strict'
import { createRequire } from 'node:module'
import * as React from 'react'
import { createMarkdownDom } from './helpers/markdown-dom.ts'
import { createSourceLoader } from './helpers/load-source.ts'
import zhCN from '../src/shared/i18n/locales/zh-CN.ts'
import type { DeliveryPreviewAction } from '../src/features/workspace/DesignSurfaceNavigation.tsx'

test('下载确认隔离画布指针、滚轮和快捷键，一次按下抬起即可操作', async t => {
  const dom = createMarkdownDom()
  const { createRoot } = createRequire(import.meta.url)('react-dom/client')
  const loader = createSourceLoader({})
  const { PptxDownloadDialog } = loader.load(loader.source('features/design-canvas/PptxDownloadDialog.tsx'))
  const container = document.createElement('div'); document.body.append(container)
  const root = createRoot(container)
  t.after(async () => { await React.act(async () => root.unmount()); dom.close() })
  const answers: boolean[] = [], canvasEvents: string[] = []
  const canvasEvent = (event: React.SyntheticEvent) => { canvasEvents.push(event.type); event.preventDefault() }
  await React.act(async () => root.render(React.createElement('div', { onPointerDown: canvasEvent, onDoubleClick: canvasEvent, onWheel: canvasEvent, onKeyDown: canvasEvent }, React.createElement(PptxDownloadDialog, {
    validation: { checkedSlides: 1, totalSlides: 1, issues: [] }, proofread: false, onConfirm: (value: boolean) => answers.push(value),
  }))))
  const dialog = document.querySelector<HTMLElement>('[role="alertdialog"]')!
  assert.equal(container.contains(dialog), false, '确认弹窗通过 Portal 挂到画布 DOM 之外')
  const buttons = [...dialog.querySelectorAll<HTMLButtonElement>('button')]
  for (const label of ['返回检查', '接受差异并下载']) {
    const button = buttons.find(button => button.textContent === label)!
    const down = new window.MouseEvent('pointerdown', { bubbles: true, cancelable: true, button: 0 })
    await React.act(async () => {
      button.dispatchEvent(down)
      button.dispatchEvent(new window.MouseEvent('pointerup', { bubbles: true, button: 0 }))
      button.click()
    })
    assert.equal(down.defaultPrevented, false, '按钮按下不能被画布取消并抢走指针')
  }
  await React.act(async () => {
    dialog.dispatchEvent(new window.WheelEvent('wheel', { bubbles: true, deltaY: 100 }))
    dialog.dispatchEvent(new window.KeyboardEvent('keydown', { bubbles: true, key: ' ', code: 'Space' }))
    dialog.dispatchEvent(new window.MouseEvent('dblclick', { bubbles: true }))
  })
  assert.deepEqual(canvasEvents, [])
  assert.ok(answers.includes(false))
  assert.ok(answers.includes(true))
})

test('下载确认使用共享对话框展示全部问题并合并相同问题的页码', async t => {
  const dom = createMarkdownDom()
  const { createRoot } = createRequire(import.meta.url)('react-dom/client')
  const loader = createSourceLoader({})
  const { PptxDownloadDialog } = loader.load(loader.source('features/design-canvas/PptxDownloadDialog.tsx'))
  const container = document.createElement('div'); document.body.append(container)
  const root = createRoot(container)
  t.after(async () => { await React.act(async () => root.unmount()); dom.close() })
  const answers: boolean[] = []
  const issues = Array.from({ length: 10 }, (_, index) => ({ slide: index + 1, severity: 'warning', code: 'test', message: `待检查问题 ${index + 1}` }))
  issues.push({ ...issues[0]!, slide: 11 })
  await React.act(async () => root.render(React.createElement(PptxDownloadDialog, { validation: { checkedSlides: 11, totalSlides: 11, issues }, proofread: false, onConfirm: (value: boolean) => answers.push(value) })))
  const dialog = document.querySelector<HTMLElement>('[role="alertdialog"]')!
  assert.ok(dialog.querySelector('[data-slot="alert-dialog-title"]'))
  assert.match(dialog.textContent!, /下载前确认排版差异/)
  assert.match(dialog.textContent!, /第 1、11 页/)
  assert.match(dialog.textContent!, /待检查问题 10/, '不能像旧弹窗一样截断到前八条')
  assert.equal(dialog.querySelectorAll('li').length, 10)
  await React.act(async () => [...dialog.querySelectorAll<HTMLButtonElement>('button')].find(button => button.textContent === '返回检查')!.click())
  assert.equal(answers[0], false)
})

for (const scenario of ['success', 'preview-failed', 'repair-failed', 'unavailable', 'unchanged', 'running', 'draft'] as const) test(`PPT ${scenario} 使用统一通知，不向工具栏插入提示正文`, async t => {
  const dom = createMarkdownDom()
  const { createRoot } = createRequire(import.meta.url)('react-dom/client')
  const state: any = { documents: { s: { nodes: [], title: 'PPT', updatedAt: 1 } }, loading: {}, errors: {}, splitting: {}, processing: {}, generating: {}, selected: { s: { nodeIds: [] } }, load: async () => {} }
  const useDesignCanvas = Object.assign((selector: (value: any) => unknown) => selector(state), { getState: () => state })
  const opened: any[] = [], prompts: string[] = [], requests: any[] = []
  const errors: { message: string; title: string }[] = [], notices: { kind: string; message: string }[] = []
  const wrapper = ({ children }: any) => React.createElement('div', null, children)
  const button = ({ children, disabled, onClick }: any) => React.createElement('button', { disabled, onClick }, children)
  let fixed = false
  let finishRepair: (() => void) | undefined
  let holdPreview = false, finishPreview: (() => void) | undefined
  const loader = createSourceLoader({
    'react-i18next': { useTranslation: () => ({ t: (key: string) => key.split('.').reduce<any>((value, part) => value?.[part], zhCN) ?? key }) },
    '@/entities/design-canvas/store': { useDesignCanvas },
    '@/services/host': { host: { kind: 'electron', platform: 'darwin' } },
    '@/shared/notify-error': { notifyError: (error: Error, title: string) => errors.push({ message: error.message, title }) },
    'sonner': { toast: Object.fromEntries(['success', 'warning', 'error'].map(kind => [kind, (message: string) => notices.push({ kind, message })])) },
    './export-pptx': { canExportSlideDeck: true, DELIVERY_PPTX: 'presentation.pptx', pptxExportError: (error: Error) => error.message === 'preview_failed' ? '无法生成预览' : error.message, exportSlideDeck: async (input: any) => {
      requests.push(input)
      input.onProgress?.({ phase: input.reuseExisting ? 'preparing' : 'validating', completed: 0, total: 11 })
      if (holdPreview && input.reuseExisting) await new Promise<void>(resolve => { finishPreview = resolve })
      if (scenario === 'preview-failed') throw new Error('preview_failed')
      const validation = { version: 1, status: scenario === 'unavailable' ? 'unavailable' : fixed ? 'passed' : 'warning', reportPath: 'internal/report.html', outputDigest: fixed ? 'fixed' : 'old', checkedSlides: 11, totalSlides: 11, issues: [{ slide: 11, severity: 'warning', code: 'layout', message: '文字越界' }] }
      const accepted = input.saveDialog !== false && validation.status === 'warning' ? await input.confirmDifferences?.(validation) : validation.status === 'passed'
      return { validation, validationAccepted: accepted, saved: input.saveDialog !== false && accepted }
    } },
    './CanvasNavigation': { CanvasNavigation: () => null },
    './CanvasHelpMenu': { CanvasHelpMenu: () => null },
    './HtmlElementEditor': { HtmlElementEditor: () => null, installBundledFonts() {} },
    './audio-extraction': { extractAudioFromVideo: async () => {} },
    '@hugeicons/react': { HugeiconsIcon: () => null }, '@hugeicons/core-free-icons': {},
    '@monkeyai/ui/components/dropdown-menu': { DropdownMenu: wrapper, DropdownMenuTrigger: button, DropdownMenuContent: wrapper, DropdownMenuRadioGroup: wrapper, DropdownMenuRadioItem: wrapper, DropdownMenuItem: button, DropdownMenuSeparator: () => null },
  })
  const { DesignCanvas } = loader.load(loader.source('features/design-canvas/DesignCanvas.tsx'))
  const { DesignSurfaceNavigation } = loader.load(loader.source('features/workspace/DesignSurfaceNavigation.tsx'))
  const renderSurfaceNavigation = (previewAction: DeliveryPreviewAction) => React.createElement(DesignSurfaceNavigation, { active: 'canvas', deck: true, terminalAvailable: false, previewAction, onCanvas() {}, onBrowser() {}, onWorkspace() {} })
  const container = document.createElement('div'); document.body.append(container)
  const root = createRoot(container)
  t.after(async () => { await React.act(async () => root.unmount()); dom.close() })
  const render = (agentRunning = scenario === 'running') => React.act(async () => root.render(React.createElement(DesignCanvas, { sessionId: 's', agentRunning, cwd: '/workspace', designPath: '.monkeyai/design/s', designType: 'slide_deck', renderSurfaceNavigation, onOpenDeliveryPreview: (path: string) => opened.push({ path }), onPptxRepairBatch: async (prompt: string) => {
    prompts.push(prompt)
    if (scenario === 'repair-failed') throw new Error('聊天区还有待发送消息，请先发送或移除这些消息，再校对排版。')
    if (scenario === 'success') await new Promise<void>(resolve => { finishRepair = resolve })
    fixed = scenario === 'success'
  } })))
  await render()
  const action = (label: string) => [...container.querySelectorAll<HTMLButtonElement>('button')].find(button => button.textContent === label)!
  const noInlineFeedback = () => assert.equal(container.querySelector('.design-pptx-feedback'), null)
  assert.ok(action('校对排版'))
  assert.equal(action('校验报告'), undefined)
  const preview = () => container.querySelector<HTMLButtonElement>('.design-surface-switch [aria-label="预览"]')!
  assert.ok(preview(), 'PPT 预览入口位于左上角')
  const surfaceButtons = [...container.querySelectorAll<HTMLButtonElement>('.design-surface-switch .design-surface-navigation > .design-surface-button')]
  assert.deepEqual(surfaceButtons.map(button => button.getAttribute('aria-label')), ['画布', '预览'], '沿用画布/浏览器导航布局，仅将浏览器替换为预览')
  assert.equal(surfaceButtons[0].getAttribute('aria-pressed'), 'true')
  assert.equal(preview().getAttribute('aria-pressed'), 'false')
  assert.ok(surfaceButtons.every(button => button.querySelector('svg[width="15"][height="15"]')))
  assert.equal(preview().disabled, false)
  assert.equal(container.querySelector('[aria-label="画布工具"]')!.contains(preview()), false, '底部工具栏不再显示预览')
  assert.equal([...container.querySelectorAll('button')].filter(button => button.textContent === '预览').length, 1)
  if (scenario === 'draft') state.documents.s.nodes.push({ id: 'draft-slide', type: 'html', slideIndex: 1, draft: true })
  await React.act(async () => preview().click())
  if (scenario === 'running' || scenario === 'draft') {
    assert.equal(requests.length, 0, '未完成时不调用 PPTX 导出')
    assert.equal(opened.length, 0)
    assert.deepEqual(errors, [], '未完成不是系统错误，不弹出红色错误提示')
    assert.deepEqual(notices, [{ kind: 'warning', message: scenario === 'running'
      ? 'PPT 设计任务仍在执行中，请等待任务结束后再预览。当前已生成的页面可在画布中查看。'
      : '还有页面尚未完成，暂时无法生成 PPT 预览。请先继续完成设计任务，已生成的页面可在画布中查看。' }])
    state.documents.s.nodes.length = 0
    await render(false)
    await React.act(async () => preview().click())
    assert.equal(requests.length, 1, '任务完成后可以正常预览')
    assert.deepEqual(opened.map(file => file.path), ['presentation.pptx'])
    return
  }
  assert.equal(requests.length, 1)
  assert.equal(requests[0].saveDialog, false)
  assert.equal(requests[0].reuseExisting, true)
  assert.equal(prompts.length, 0)
  assert.equal(notices.length, 0, '预览不弹出内部校验提示')
  if (scenario === 'preview-failed') {
    assert.equal(opened.length, 0)
    assert.deepEqual(errors, [{ title: '无法打开交付预览', message: '无法生成预览' }])
  } else {
    assert.deepEqual(opened.map(file => file.path), ['presentation.pptx'])
    await React.act(async () => action('校对排版').click())
    if (scenario === 'success') {
      assert.ok(action('正在校对排版 1/3…')?.disabled, '执行进度仅更新按钮文字')
      assert.equal(preview().disabled, true, '排版校对期间左上角预览不可重复触发')
      noInlineFeedback()
      await React.act(async () => finishRepair!())
    }
    assert.ok(action('校对排版') && !action('校对排版').disabled, '结束后恢复按钮')
    assert.equal(prompts.length, scenario === 'unavailable' ? 0 : 1)
    assert.equal(requests.length, scenario === 'unavailable' || scenario === 'repair-failed' ? 2 : 3)
    assert.deepEqual(opened.map(file => file.path), ['presentation.pptx'], '修复过程不打开报告或预览')
    assert.ok(requests.every(input => input.saveDialog === false))
    if (scenario === 'repair-failed') {
      assert.deepEqual(errors, [{ title: '排版校对已停止', message: '聊天区还有待发送消息，请先发送或移除这些消息，再校对排版。' }])
      assert.equal(notices.length, 0)
    } else {
      assert.deepEqual(errors, [])
      assert.equal(notices.length, 1)
      assert.equal(notices[0]!.kind, scenario === 'success' ? 'success' : 'warning')
      assert.match(notices[0]!.message, scenario === 'success' ? /排版校对完成，检查通过/ : scenario === 'unavailable' ? /检查未完成/ : /未产生有效排版修改/)
    }
    if (scenario === 'success') {
      assert.ok(requests.slice(1).every(input => !input.reuseExisting), '校对复检不能走只读预览捷径')
      holdPreview = true
      await React.act(async () => action('预览').click())
      assert.ok(action('正在准备预览…'), '修复后的预览不能误报重新导出')
      assert.doesNotMatch(container.querySelector('[aria-label="画布工具"]')!.textContent!, /正在生成|整稿导出并校验/)
      assert.equal(prompts.length, 1, '预览不再次触发修复')
      await React.act(async () => finishPreview!())
      assert.equal(requests.at(-1).reuseExisting, true)
      assert.deepEqual(opened.map(file => file.path), ['presentation.pptx', 'presentation.pptx'])
      holdPreview = false
      await React.act(async () => [...container.querySelectorAll<HTMLButtonElement>('button')].find(button => button.textContent?.includes('可编辑 PPTX'))!.click())
      assert.equal(document.querySelector('[role="alertdialog"]'), null, '校对通过后直接下载，不再弹差异确认')
      assert.equal(requests.at(-1).reuseExisting, true)
      assert.match(notices.at(-1)!.message, /已保存通过排版检查/)
    }
    if (scenario === 'unchanged') {
      const download = () => [...container.querySelectorAll<HTMLButtonElement>('button')].find(button => button.textContent?.includes('可编辑 PPTX'))!
      const before = notices.length
      await React.act(async () => download().click())
      const dialog = () => document.querySelector<HTMLElement>('[role="alertdialog"]')!
      assert.ok(dialog(), '下载差异使用共享客户端对话框')
      assert.match(dialog().textContent!, /校对后仍有排版差异/)
      assert.match(dialog().textContent!, /不是校对前的旧文件/)
      assert.match(dialog().textContent!, /第 11 页/)
      assert.equal(preview().disabled, true)
      const clickDialogAction = (label: string) => React.act(async () => {
        const button = [...dialog().querySelectorAll<HTMLButtonElement>('button')].find(button => button.textContent === label)!
        const down = new window.MouseEvent('pointerdown', { bubbles: true, cancelable: true, button: 0 })
        button.dispatchEvent(down)
        assert.equal(down.defaultPrevented, false, '真实画布不能抢走弹窗按钮的指针按下')
        button.dispatchEvent(new window.MouseEvent('pointerup', { bubbles: true, button: 0 }))
        button.click()
      })
      await clickDialogAction('返回检查')
      assert.equal(document.querySelector('[role="alertdialog"]'), null)
      assert.equal(notices.length, before, '取消不再追加误导性警告')
      await React.act(async () => download().click())
      await clickDialogAction('接受差异并下载')
      assert.equal(document.querySelector('[role="alertdialog"]'), null)
      assert.match(notices.at(-1)!.message, /包含已确认的排版差异/)
      assert.doesNotMatch(notices.at(-1)!.message, /通过排版检查/)
    }
    if (scenario === 'unavailable') {
      await React.act(async () => [...container.querySelectorAll<HTMLButtonElement>('button')].find(button => button.textContent?.includes('可编辑 PPTX'))!.click())
      assert.equal(notices.at(-1)!.kind, 'warning')
      assert.match(notices.at(-1)!.message, /可使用“校对排版”处理/)
    }
  }
  assert.equal(preview().disabled, false, '操作结束后左上角预览恢复可用')
  noInlineFeedback()
  const toolbar = container.querySelector('[role="toolbar"][aria-label="画布工具"]')
  assert.ok(toolbar)
  assert.doesNotMatch(toolbar.textContent!, /排版校对已停止|无法生成预览|暂无法自动修复|未产生有效排版修改|尚有排版问题/)
})
