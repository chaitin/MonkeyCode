/**
 * [INPUT]: 真实画布帮助菜单、平台快捷键和十语离线词表。
 * [OUTPUT]: 验证教程与反馈入口、随工具上下文变化的按键，以及打开面板时的语言切换。
 * [POS]: 画布帮助交互的桌面回归。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
import { beforeEach, test } from 'node:test'
import assert from 'node:assert/strict'
import { createRequire } from 'node:module'
import * as React from 'react'
import { createMarkdownDom } from './helpers/markdown-dom.ts'
import { createSourceLoader, initTestI18n } from './helpers/load-source.ts'

beforeEach(async () => { await initTestI18n('zh-CN') })

test('canvas help button opens the guide menu', async (t) => {
  const dom = createMarkdownDom()
  const { createRoot } = createRequire(import.meta.url)('react-dom/client')
  const opened: string[] = []
  const feedback: string[] = []
  const wrapper = ({ children }: any) => React.createElement('div', null, children)
  const button = ({ children, onClick, className, ...rest }: any) => React.createElement('button', { type: 'button', className, onClick, 'aria-label': rest['aria-label'] }, children)
  const loader = createSourceLoader({
    '@hugeicons/react': { HugeiconsIcon: ({ icon, ...props }: any) => React.createElement('svg', { 'data-icon': icon, 'aria-hidden': props['aria-hidden'] }) },
    '@hugeicons/core-free-icons': { HelpCircleIcon: 'help-circle' },
    '@monkeyai/ui/components/dropdown-menu': {
      DropdownMenu: wrapper,
      DropdownMenuTrigger: button,
      DropdownMenuContent: wrapper,
      DropdownMenuItem: button,
    },
  })
  const { CanvasHelpMenu } = loader.load(loader.source('features/design-canvas/CanvasHelpMenu.tsx'))
  const container = document.createElement('div')
  document.body.append(container)
  const root = createRoot(container)
  t.after(async () => { await React.act(async () => root.unmount()); dom.close() })
  // 设置与反馈弹窗由页面层传进来，帮助菜单自己不 import 别的 feature
  await React.act(async () => root.render(React.createElement(CanvasHelpMenu, { onOpenSettings: (section: string) => opened.push(section), onOpenFeedback: (category: string) => feedback.push(category) })))
  const helpButton = container.querySelector('button[aria-label="帮助指南"]')
  assert.ok(helpButton)
  assert.equal(helpButton.querySelector('svg[data-icon="help-circle"]')?.getAttribute('aria-hidden'), 'true')
  assert.deepEqual([...container.querySelectorAll('.design-help-menu-item')].map(item => item.textContent), ['教程', '反馈', '功能许愿', '快捷键'])
  const shortcuts = [...container.querySelectorAll('button')].find(item => item.textContent === '快捷键')!
  await React.act(async () => shortcuts.click())
  assert.match(container.querySelector('.design-help-panel')?.textContent ?? '', /选择、框选容器/)
  const appShortcuts = [...container.querySelectorAll('button')].find(item => item.textContent === '应用快捷键')!
  await React.act(async () => appShortcuts.click())
  assert.deepEqual(opened, ['shortcuts'])

  const feedbackItem = [...container.querySelectorAll('button')].find(item => item.textContent === '反馈')!
  await React.act(async () => feedbackItem.click())
  assert.match(container.querySelector('.design-help-panel')?.textContent ?? '', /提交反馈/)
  assert.match(container.querySelector('.design-help-panel')?.textContent ?? '', /打开诊断/)
  const outside = document.createElement('div')
  document.body.append(outside)
  await React.act(async () => outside.dispatchEvent(new window.Event('pointerdown', { bubbles: true })))
  assert.equal(container.querySelector('.design-help-panel'), null)

  // 反馈和功能许愿都打开同一个反馈弹窗，只是预选的分类不同
  await React.act(async () => feedbackItem.click())
  const submit = [...container.querySelectorAll('button')].find(item => item.textContent === '提交反馈')!
  await React.act(async () => submit.click())
  assert.deepEqual(feedback, ['bug'])
  assert.equal(container.querySelector('.design-help-panel'), null)
  const wish = [...container.querySelectorAll('button')].find(item => item.textContent === '功能许愿')!
  await React.act(async () => wish.click())
  const wishSubmit = [...container.querySelectorAll('button')].find(item => item.textContent === '提交许愿')!
  await React.act(async () => wishSubmit.click())
  assert.deepEqual(feedback, ['bug', 'feature'])
  assert.deepEqual(opened, ['shortcuts'], 'the feedback panel no longer detours through the settings dialog')
})

test('canvas shortcuts follow the current surface instead of one flat list', async (t) => {
  const dom = createMarkdownDom()
  const { createRoot } = createRequire(import.meta.url)('react-dom/client')
  const wrapper = ({ children }: any) => React.createElement('div', null, children)
  const button = ({ children, onClick, className, ...rest }: any) => React.createElement('button', { type: 'button', className, onClick, 'aria-label': rest['aria-label'], 'aria-expanded': rest['aria-expanded'] }, children)
  const loader = createSourceLoader({
    '@hugeicons/react': { HugeiconsIcon: () => null },
    '@hugeicons/core-free-icons': {},
    '@monkeyai/ui/components/dropdown-menu': {
      DropdownMenu: wrapper,
      DropdownMenuTrigger: button,
      DropdownMenuContent: wrapper,
      DropdownMenuItem: button,
    },
  })
  const { CanvasHelpMenu } = loader.load(loader.source('features/design-canvas/CanvasHelpMenu.tsx'))
  const { canvasShortcutGroups } = loader.load(loader.source('features/design-canvas/canvas-shortcuts.ts'))
  const container = document.createElement('div')
  document.body.append(container)
  const root = createRoot(container)
  t.after(async () => { await React.act(async () => root.unmount()); dom.close() })

  const i18n = await initTestI18n('zh-CN', 'ar')
  const translate = i18n.getFixedT('zh-CN')
  const blank = canvasShortcutGroups(translate, { mac: true })
  assert.deepEqual(blank.map((group: { id: string }) => group.id), ['view', 'edit'])
  const textCanvas = canvasShortcutGroups(translate, { mac: false, nodeTypes: ['text'] })
  assert.equal(textCanvas.some((group: { id: string }) => group.id === 'image'), false)
  const textGroup = textCanvas.find((group: { id: string }) => group.id === 'text')
  assert.equal(textGroup.open, true)
  assert.equal(textGroup.rows[0].label, '保存并退出')
  assert.deepEqual(textGroup.rows[0].chords[0].keys, ['Ctrl', 'S'])
  assert.equal(textGroup.rows[1].label, '退出编辑')
  const pen = canvasShortcutGroups(translate, { mac: true, tool: 'pen', nodeTypes: ['image', 'text'] })
  assert.equal(pen[0].id, 'pen')
  assert.equal(pen[0].open, true)
  assert.match(pen[0].note, /⌥/)
  assert.equal(pen.find((group: { id: string }) => group.id === 'image').open, false)

  await React.act(async () => root.render(React.createElement(CanvasHelpMenu, {
    onOpenSettings: () => undefined,
    onOpenFeedback: () => undefined,
    shortcutContext: { mac: true, nodeTypes: ['text', 'image'] },
  })))
  const shortcuts = [...container.querySelectorAll('button')].find(item => item.textContent === '快捷键')!
  await React.act(async () => shortcuts.click())
  const panel = container.querySelector('.design-help-panel')!
  assert.match(panel.textContent ?? '', /保存并退出/)
  assert.match(panel.textContent ?? '', /退出编辑/)
  assert.equal(panel.querySelector('.is-shortcuts') ?? panel.classList.contains('is-shortcuts'), true)
  assert.equal([...panel.querySelectorAll('kbd')].some(key => key.textContent === 'Alt / Option'), false)
  const imageGroup = [...panel.querySelectorAll('button')].find(item => item.textContent?.startsWith('图片'))!
  assert.equal(imageGroup.getAttribute('aria-expanded'), 'false')
  assert.match(imageGroup.textContent ?? '', /裁剪/)
  await React.act(async () => imageGroup.click())
  assert.match(panel.textContent ?? '', /确认裁剪、抠图或切图/)
  assert.doesNotMatch(panel.textContent ?? '', /Alt \/ Option/)
  await React.act(async () => { await i18n.changeLanguage('ar') })
  assert.equal(panel, container.querySelector('.design-help-panel'))
  assert.equal(panel.getAttribute('aria-label'), i18n.t('canvasHelp.shortcuts'))
  assert.ok(panel.textContent?.includes(i18n.t('canvasHelp.confirmImage')), '换语言保留展开的图片快捷键')
  assert.equal(panel.querySelector('.design-help-keys')?.getAttribute('dir'), 'ltr')

})
