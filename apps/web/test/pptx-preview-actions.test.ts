/**
 * [INPUT]: 依赖真实画布、隔离 DOM 与可控的 PPT 导出和保存接口。
 * [OUTPUT]: 验证下载与校对各自的门禁和进度。校对中切换十语不重复提交，完成通知使用当前语言。
 * [POS]: PPT 交付操作的组件回归；宿主显式提供本机设备目标，不执行真实导出或文件写入。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
import test from 'node:test'
import assert from 'node:assert/strict'
import { createRequire } from 'node:module'
import * as React from 'react'
import { createMarkdownDom } from './helpers/markdown-dom.ts'
import { createSourceLoader, initTestI18n } from './helpers/load-source.ts'
import { DESKTOP_LOCALES } from '@monkeyai/protocol/desktop-locale'

for (const scenario of ['success', 'preview-failed', 'repair-failed', 'unavailable', 'unchanged', 'running', 'draft', 'download-cancelled', 'download-missing'] as const) test(`PPT ${scenario} 下载只另存已有文件，预览与校对独立`, async t => {
  const dom = createMarkdownDom()
  const locale = await initTestI18n(...DESKTOP_LOCALES.map(item => item.value))
  const { createRoot } = createRequire(import.meta.url)('react-dom/client')
  const state: any = { documents: { s: { nodes: [], title: 'PPT', updatedAt: 1 } }, loading: {}, errors: {}, splitting: {}, processing: {}, generating: {}, selected: { s: { nodeIds: [] } }, load: async () => {} }
  const useDesignCanvas = Object.assign((selector: (value: any) => unknown) => selector(state), { getState: () => state })
  const opened: any[] = [], prompts: string[] = [], requests: any[] = [], saves: any[] = []
  const errors: { message: string; title: string }[] = [], notices: { kind: string; message: string }[] = []
  const wrapper = ({ children }: any) => React.createElement('div', null, children)
  const button = ({ children, disabled, onClick }: any) => React.createElement('button', { disabled, onClick }, children)
  let fixed = false, holdSave = true
  let finishRepair: (() => void) | undefined, finishSave: (() => void) | undefined
  let holdPreview = false, finishPreview: (() => void) | undefined
  const loader = createSourceLoader({
    '@hugeicons/react': { HugeiconsIcon: () => null }, '@hugeicons/core-free-icons': {},
    '@/entities/design-canvas/store': { useDesignCanvas },
    '@/services/host': { windowTarget: () => undefined, host: { kind: 'electron', platform: 'darwin' } },
    '@/shared/notify-error': { notifyError: (error: Error, title: string) => errors.push({ message: error.message, title }) },
    'sonner': { toast: Object.fromEntries(['success', 'warning', 'error'].map(kind => [kind, (message: string) => notices.push({ kind, message })])) },
    './export-pptx': {
      canExportSlideDeck: true, DELIVERY_PPTX: 'presentation.pptx',
      pptxExportError: (error: Error) => error.message === 'preview_failed' ? '无法生成预览' : error.message,
      pptxDownloadError: () => '尚未生成可下载的 PPTX，请先打开预览或完成排版校对。',
      downloadSlideDeck: async (input: any) => {
        saves.push(input)
        if (holdSave) await new Promise<void>(resolve => { finishSave = resolve })
        if (scenario === 'download-missing') throw new Error('file_unavailable')
        return { saved: scenario !== 'download-cancelled' }
      },
      exportSlideDeck: async (input: any) => {
        requests.push(input)
        input.onProgress?.({ phase: input.reuseExisting ? 'preparing' : 'validating', completed: 0, total: 11 })
        if (holdPreview && input.reuseExisting) await new Promise<void>(resolve => { finishPreview = resolve })
        if (scenario === 'preview-failed') throw new Error('preview_failed')
        return { validation: { version: 1, status: scenario === 'unavailable' ? 'unavailable' : fixed ? 'passed' : 'warning', reportPath: 'internal/report.html', outputDigest: fixed ? 'fixed' : 'old', checkedSlides: 11, totalSlides: 11, issues: [{ slide: 11, severity: 'warning', code: 'layout', message: '文字越界' }] } }
      },
    },
    './CanvasNavigation': { CanvasNavigation: () => null },
    './CanvasHelpMenu': { CanvasHelpMenu: () => null },
    './HtmlElementEditor': { HtmlElementEditor: () => null, installBundledFonts() {} },
    './audio-extraction': { extractAudioFromVideo: async () => {} },
    '@monkeyai/ui/components/dropdown-menu': { DropdownMenu: wrapper, DropdownMenuTrigger: button, DropdownMenuContent: wrapper, DropdownMenuRadioGroup: wrapper, DropdownMenuRadioItem: wrapper, DropdownMenuItem: button, DropdownMenuSeparator: () => null },
  })
  const { DesignCanvas } = loader.load(loader.source('features/design-canvas/DesignCanvas.tsx'))
  const container = document.createElement('div'); document.body.append(container)
  const root = createRoot(container)
  t.after(async () => { await React.act(async () => root.unmount()); dom.close() })
  const render = async (running = scenario === 'running', designType = 'slide_deck') => React.act(async () => root.render(React.createElement(DesignCanvas, {
    sessionId: 's', cwd: '/workspace', designPath: '.monkeyai/design/s', designType, agentRunning: running,
    onOpenDeliveryPreview: (path: string, options?: unknown) => opened.push({ path, options }),
    onPptxRepairBatch: async (prompt: string) => {
      prompts.push(prompt)
      if (scenario === 'repair-failed') throw new Error('聊天区还有待发送消息，请先发送或移除这些消息，再校对排版。')
      if (scenario === 'success') { await new Promise<void>(resolve => { finishRepair = resolve }); fixed = true }
    },
  })))
  await render()
  const action = (text: string) => [...container.querySelectorAll<HTMLButtonElement>('button')].find(button => button.textContent === text)!
  const preview = () => container.querySelector<HTMLButtonElement>('[aria-label="画布工具"] [aria-label="预览 PPT"]')!
  const download = () => [...container.querySelectorAll<HTMLButtonElement>('button')].find(button => button.textContent?.includes('可编辑 PPTX'))!
  assert.ok(action('校对排版'))
  assert.equal(action('校验报告'), undefined)
  assert.ok(preview(), '未选中任何页面也能从底部工具栏预览整份 PPT')
  assert.equal(preview().previousElementSibling, action('校对排版'))
  assert.ok(preview().nextElementSibling?.textContent?.includes('下载'))
  if (scenario === 'draft') state.documents.s.nodes.push({ id: 'draft-slide', type: 'html', slideIndex: 1, draft: true })

  await React.act(async () => download().click())
  assert.deepEqual(saves, [{ sessionId: 's', title: 'PPT' }])
  assert.equal(requests.length, 0, '下载不能调用生成或校验接口')
  assert.equal(prompts.length, 0, '下载不触发排版校对')
  assert.equal(document.querySelector('[role="alertdialog"]'), null, '下载不弹排版确认')
  assert.ok(action('正在保存 PPTX…')?.disabled)
  assert.equal(preview().disabled, true)
  assert.equal(notices.length, 0, '写入结束前不能提示已保存')
  await React.act(async () => finishSave!())
  holdSave = false
  assert.equal(preview().disabled, false)
  if (scenario === 'download-cancelled') assert.equal(notices.length, 0, '取消选址不显示成功或警告')
  else if (scenario === 'download-missing') {
    assert.deepEqual(errors, [{ title: '保存 PPTX 失败', message: '尚未生成可下载的 PPTX，请先打开预览或完成排版校对。' }])
    assert.equal(requests.length, 0, '文件缺失不偷偷生成')
  } else assert.deepEqual(notices, [{ kind: 'success', message: '已保存当前 PPTX' }])
  errors.length = 0; notices.length = 0

  await React.act(async () => preview().click())
  if (scenario === 'running' || scenario === 'draft') {
    assert.equal(requests.length, 0, '任务未完成时不生成预览，但已有 PPTX 可独立保存')
    assert.equal(opened.length, 0)
    assert.equal(errors.length, 0)
    assert.match(notices[0]!.message, scenario === 'running' ? /PPT 设计任务仍在执行中/ : /还有页面尚未完成/)
    state.documents.s.nodes.length = 0
    await render(false)
    await React.act(async () => preview().click())
    assert.equal(requests.length, 1)
    assert.deepEqual(opened.map(file => file.path), ['presentation.pptx'])
    return
  }
  assert.equal(requests.length, 1)
  assert.equal(requests[0].saveDialog, false)
  assert.equal(requests[0].reuseExisting, true)
  assert.equal(notices.length, 0)
  if (scenario === 'preview-failed') {
    assert.deepEqual(errors, [{ title: '无法打开交付预览', message: '无法生成预览' }])
    return
  }
  await React.act(async () => action('校对排版').click())
  if (scenario === 'success') {
    assert.ok(action('正在校对排版 1/3…')?.disabled)
    assert.equal(preview().disabled, true)
    const repairButton = action('正在校对排版 1/3…')
    for (const { value } of DESKTOP_LOCALES) {
      await React.act(async () => { await locale.changeLanguage(value) })
      assert.equal(repairButton.textContent, locale.t('pptx.repair.fixing', { round: 1, max: 3 }))
      assert.equal(repairButton.disabled, true)
    }
    assert.equal(prompts.length, 1, '切换语言不重发修复请求')
    await React.act(async () => finishRepair!())
    assert.equal(notices.at(-1)?.message, locale.t('pptx.repair.fixed'))
    await React.act(async () => { await locale.changeLanguage('zh-CN') })
  }
  assert.ok(!action('校对排版').disabled)
  assert.equal(prompts.length, scenario === 'unavailable' ? 0 : 1)
  assert.equal(requests.length, scenario === 'unavailable' || scenario === 'repair-failed' ? 2 : 3)
  assert.deepEqual(opened.map(file => file.path), ['presentation.pptx'], '校对不自动打开报告或预览')
  assert.ok(requests.every(input => input.saveDialog === false))
  if (scenario === 'repair-failed') assert.equal(errors.at(-1)!.title, '排版校对已停止')
  else assert.match(notices.at(-1)!.message, scenario === 'success' ? /اجتاز التخطيط الفحص بعد التصحيح/ : scenario === 'unavailable' ? /检查未完成/ : /未产生有效排版修改/)
  if (scenario === 'success') {
    assert.ok(requests.slice(1).every(input => !input.reuseExisting))
    holdPreview = true
    await React.act(async () => preview().click())
    assert.equal(preview().textContent, '正在准备预览…')
    assert.ok(preview().disabled)
    const pendingRequests = requests.length
    await React.act(async () => preview().click())
    assert.equal(requests.length, pendingRequests, '准备期间不能重复发起预览')
    await React.act(async () => finishPreview!())
    holdPreview = false
  }
  const before = requests.length
  await React.act(async () => download().click())
  assert.equal(requests.length, before, '校对后另存当前文件，不再生成或复检')
  assert.equal(document.querySelector('[role="alertdialog"]'), null)
  assert.equal(saves.length, 2)
  assert.equal(preview().disabled, false)
  assert.equal(container.querySelector('.design-pptx-feedback'), null)
  await render(false, 'image')
  assert.equal(preview(), null, '普通画布不显示整份 PPT 的预览入口')
})
