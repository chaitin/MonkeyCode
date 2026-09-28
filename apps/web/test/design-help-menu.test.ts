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
  const wrapper = ({ children }: any) => React.createElement('div', null, children)
  const button = ({ children, onClick, className, ...rest }: any) => React.createElement('button', { type: 'button', className, onClick, 'aria-label': rest['aria-label'] }, children)
  const loader = createSourceLoader({
    '@/features/settings/useSettingsDialog': { useSettingsDialog: () => ({ show: (section: string) => opened.push(section) }) },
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
  await React.act(async () => root.render(React.createElement(CanvasHelpMenu)))
  assert.equal(container.querySelector('[aria-label="帮助指南"]')?.textContent, '?')
  assert.deepEqual([...container.querySelectorAll('.design-help-menu-item')].map(item => item.textContent), ['教程', '反馈', '功能许愿', '快捷键'])
  const shortcuts = [...container.querySelectorAll('button')].find(item => item.textContent === '快捷键')!
  await React.act(async () => shortcuts.click())
  assert.match(container.querySelector('.design-help-panel')?.textContent ?? '', /选择、框选容器/)
  const appShortcuts = [...container.querySelectorAll('button')].find(item => item.textContent === '应用快捷键')!
  await React.act(async () => appShortcuts.click())
  assert.deepEqual(opened, ['shortcuts'])

  const feedback = [...container.querySelectorAll('button')].find(item => item.textContent === '反馈')!
  await React.act(async () => feedback.click())
  assert.match(container.querySelector('.design-help-panel')?.textContent ?? '', /打开诊断/)
  const outside = document.createElement('div')
  document.body.append(outside)
  await React.act(async () => outside.dispatchEvent(new window.Event('pointerdown', { bubbles: true })))
  assert.equal(container.querySelector('.design-help-panel'), null)
})
