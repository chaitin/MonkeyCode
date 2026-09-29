import { test } from 'node:test'
import assert from 'node:assert/strict'
import { createRequire } from 'node:module'
import * as React from 'react'
import { createMarkdownDom } from './helpers/markdown-dom.ts'
import { createSourceLoader } from './helpers/load-source.ts'

test('canvas help button opens the guide menu', async (t) => {
  const dom = createMarkdownDom()
  const { createRoot } = createRequire(import.meta.url)('react-dom/client')
  const opened: string[] = []
  const feedback: string[] = []
  const wrapper = ({ children }: any) => React.createElement('div', null, children)
  const button = ({ children, onClick, className, ...rest }: any) => React.createElement('button', { type: 'button', className, onClick, 'aria-label': rest['aria-label'] }, children)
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
  const container = document.createElement('div')
  document.body.append(container)
  const root = createRoot(container)
  t.after(async () => { await React.act(async () => root.unmount()); dom.close() })
  // 设置与反馈弹窗由页面层传进来，帮助菜单自己不 import 别的 feature
  await React.act(async () => root.render(React.createElement(CanvasHelpMenu, { onOpenSettings: (section: string) => opened.push(section), onOpenFeedback: (category: string) => feedback.push(category) })))
  assert.equal(container.querySelector('[aria-label="帮助指南"]')?.textContent, '?')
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
