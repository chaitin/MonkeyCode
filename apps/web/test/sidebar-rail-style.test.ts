/**
 * [INPUT]: 依赖侧栏样式与手柄组件源码。
 * [OUTPUT]: 验证调宽竖条在深色、冰川蓝、磨砂灰使用和浅色同一档明度差的实色，不受侧栏通用悬停底色影响，且不挂系统提示。
 * [POS]: 侧栏调宽手柄主题回归；不启动浏览器。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'

const css = readFileSync(new URL('../src/app/shell/sidebar.css', import.meta.url), 'utf8')
const emboss = readFileSync(new URL('../src/app/emboss.css', import.meta.url), 'utf8')
const sidebar = readFileSync(new URL('../src/app/shell/AppSidebar.tsx', import.meta.url), 'utf8')
const rail = readFileSync(new URL('../../../packages/ui/src/components/sidebar.tsx', import.meta.url), 'utf8')

test('调宽竖条在深色、冰川蓝、磨砂灰另写实色，不弹系统提示', () => {
  assert.match(css, /html\.dark:not\(\[data-theme\]\) \{\s*--sidebar-rail-grip: oklch\(0\.42 0 0\);/)
  assert.match(css, /:root\[data-theme='century-blue'\] \{\s*--sidebar-rail-grip: oklch\(0\.55 0 0\);/)
  assert.match(css, /:root\[data-theme='textured-gray'\] \{\s*--sidebar-rail-grip: oklch\(0\.5 0 0\);/)
  assert.match(css, /\.app-sidebar \[data-slot='sidebar-rail'\] \{[^}]*background: transparent;/)
  assert.match(css, /border-inline-end-width: 0;/)
  assert.match(css, /inset: 50% auto auto;/)
  assert.match(emboss, /sidebar-inner'] :is\(button, a\)[^{]*:not\(\[data-slot='sidebar-rail'\]\):not\(:disabled\):is\(:hover/)
  assert.match(css, /background: var\(--sidebar-rail-grip, var\(--muted-foreground\)\);/)
  assert.doesNotMatch(sidebar, /SidebarRail[\s\S]*title=\{t\('nav\.sidebarRail'\)\}/)
  assert.doesNotMatch(rail, /title="Resize Sidebar"/)
})
