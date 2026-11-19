/**
 * [INPUT]: 生产现代平台与 Electron 原生视图边界替身。
 * [OUTPUT]: 验证网页自身收到圆角、调整和清除裁切不改变视口尺寸，以及隐藏后恢复保留裁切。
 * [POS]: 原生网页不能只依赖外层 View 的圆角；不把矩形和样式断言当作像素验收。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { loadPlatformModule } from './modern-platform-fixture.mjs'

function fixture() {
  class View {
    children = []
    addChildView(child) { this.children.push(child) }
    removeChildView(child) { this.children = this.children.filter(value => value !== child) }
    setBounds(bounds) { this.bounds = bounds }
    setVisible(visible) { this.visible = visible }
    setBorderRadius(radius) { this.radius = radius }
  }
  class Page extends View {
    webContents = { isDestroyed: () => false, close() {} }
  }
  const owner = { id: 1, contentView: new View(), isDestroyed: () => false }
  const electron = { View, WebContentsView: Page, BrowserWindow: { fromId: () => owner } }
  const platform = loadPlatformModule('modern', { electron, './frame-navigation': {}, './network': {} }).modernPlatform
  const view = platform.createView(owner.id, 'corners', { detachWhenHidden: true })
  view.setVisible(true)
  const frame = owner.contentView.children[0], clip = frame.children[0], page = clip.children[0]
  return { view, frame, clip, page, owner }
}

test('圆角必须直接应用到原生网页，不能只设置外层裁切容器', () => {
  const { view, frame, page, owner } = fixture()
  view.setBounds({ x: 32, y: 96, width: 360, height: 260 })
  view.setBorderRadius(22, true)
  assert.equal(page.radius, 22, '独立的网页原生层必须收到圆角')
  assert.deepEqual(frame.bounds, { x: 32, y: 96, width: 360, height: 260 })
  assert.deepEqual(page.bounds, { x: 0, y: 22, width: 360, height: 260 }, '网页保持原尺寸，不通过扩大或上移网页裁掉顶部')
  view.setVisible(false)
  assert.equal(owner.contentView.children.length, 0)
  view.setVisible(true)
  assert.equal(owner.contentView.children[0], frame)
  assert.equal(page.radius, 22)
})

test('调整尺寸、切换圆角模式和清除圆角同步到网页原生层', () => {
  const { view, page } = fixture()
  view.setBounds({ x: 0, y: 0, width: 200, height: 150 })
  view.setBorderRadius(22, true)
  view.setBounds({ x: 8, y: 12, width: 80, height: 30 })
  assert.equal(page.radius, 15, '半径随实际视口收敛')
  assert.deepEqual(page.bounds, { x: 0, y: 15, width: 80, height: 30 })
  view.setBorderRadius(8)
  assert.equal(page.radius, 8)
  assert.deepEqual(page.bounds, { x: 0, y: 0, width: 80, height: 30 })
  view.setBorderRadius(0, true)
  assert.equal(page.radius, 0, '矩形视口不能残留上一次的原生圆角')
  assert.deepEqual(page.bounds, { x: 0, y: 0, width: 80, height: 30 })
})
