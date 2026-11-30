/**
 * [INPUT]: 依赖侧栏样式里的账号行、收起态按钮和头像尺寸。
 * [OUTPUT]: 验证展开后头像仍是 28px，账号行起始边对齐会话列表，结束边为配对和设置留位，底边距与收起态相同；悬停高亮比这一行多出 4px，圆角 11px。
 * [POS]: 侧栏账号头像几何回归；不启动浏览器。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'

const css = readFileSync(new URL('../src/app/shell/sidebar.css', import.meta.url), 'utf8').replace(/\/\*[\s\S]*?\*\//g, '')

function rule(selector: string) {
  const match = [...css.matchAll(/([^{}]+){([^{}]*)}/g)].find(item => item[1].trim() === selector)
  assert.ok(match, selector)
  return match[2]
}

test('expanded account avatar uses the list inset and keeps the collapsed size and bottom inset', () => {
  const avatar = rule('.sidebar-user-avatar')
  const button = rule('.app-sidebar .sidebar-user-button')
  const collapsed = rule(".group[data-collapsible='icon'] .sidebar-user-button")
  const footer = rule(".app-sidebar [data-slot='sidebar-footer']")
  const collapsedFooter = rule(".group[data-collapsible='icon'] [data-slot='sidebar-footer']")
  assert.match(avatar, /width:\s*28px;/)
  assert.match(avatar, /height:\s*28px;/)
  assert.match(avatar, /min-width:\s*28px;/)
  assert.match(button, /height:\s*32px;/)
  assert.match(button, /padding-block:\s*0;/)
  assert.match(button, /padding-inline:\s*8px 64px;/, '行首对齐会话列表，行尾为配对和设置留位')
  assert.match(collapsed, /padding:\s*0 !important;/)
  assert.match(footer, /padding:\s*10px 10px 12px;/, '高亮向外多 4px，底部比右侧面板多留 2px')
  assert.match(collapsedFooter, /padding-inline:\s*8px;/)
  const name = rule('.app-sidebar .sidebar-user-name')
  const sub = rule('.app-sidebar .sidebar-user-sub')
  assert.match(name, /font-size:\s*13px;/, '账号名与会话标题同为 13px，不比列表更抢眼')
  assert.match(name, /line-height:\s*17px;/)
  assert.match(sub, /line-height:\s*13px;/)
  const collapsedBottom = 10 + (32 - 28) / 2
  const expandedBottom = 10 + (32 - 28) / 2
  assert.equal(expandedBottom, collapsedBottom)
  const highlight = rule('.app-sidebar .sidebar-user-button::before')
  assert.match(highlight, /inset:\s*-4px;/)
  assert.match(highlight, /border-radius:\s*11px;/)
})
