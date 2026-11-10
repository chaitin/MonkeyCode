/**
 * [INPUT]: 真实 PageHeader、可控侧栏上下文与隔离 DOM。
 * [OUTPUT]: 验证窄屏入口不受桌面开关影响，宽屏仍遵守调用方选择与折叠状态。
 * [POS]: 页面导航入口回归；抽屉实际打开由会话布局浏览器用例验证。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { act, createElement } from 'react'
import { createMarkdownDom } from './helpers/markdown-dom.ts'
import { createSourceLoader, fakeTranslation } from './helpers/load-source.ts'

test('窄屏始终保留会话列表入口，桌面开关只影响宽屏', async t => {
  const dom = createMarkdownDom()
  const { createRoot } = await import('react-dom/client')
  let context = { open: true, isMobile: false }
  let toggles = 0
  const loader = createSourceLoader({
    'react-i18next': fakeTranslation(),
    '@monkeyai/ui/components/sidebar': {
      useSidebar: () => context,
      SidebarTrigger: (props: Record<string, unknown>) => createElement('button', { ...props, onClick: () => toggles++ }),
    },
  })
  const { PageHeader } = loader.load(loader.source('shared/layout/PageHeader.tsx'))
  const container = document.body.appendChild(document.createElement('div'))
  const root = createRoot(container)
  t.after(async () => { await act(async () => root.unmount()); dom.close() })
  for (const isMobile of [false, true]) {
    for (const open of [false, true]) {
      for (const sidebarTrigger of [false, true]) {
        context = { open, isMobile }
        await act(async () => root.render(createElement(PageHeader, { title: '新建会话', sidebarTrigger })))
        const trigger = container.querySelector<HTMLButtonElement>('button[aria-label="nav.showSidebar"]')
        assert.equal(Boolean(trigger), isMobile || sidebarTrigger && !open, JSON.stringify({ isMobile, open, sidebarTrigger }))
        if (trigger) {
          const before = toggles
          await act(async () => trigger.click())
          assert.equal(toggles, before + 1)
        }
      }
    }
  }
})
