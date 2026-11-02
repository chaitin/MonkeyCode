/**
 * [INPUT]: 分类横排的滚轮换算，以及隔离渲染的设计分类入口。
 * [OUTPUT]: 验证上下滚轮左右翻，放得下、翻到头、左右滚和缩放滚轮都不拦住页面。
 * [POS]: 设计分类横排的滚轮回归，不请求网络。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
import assert from 'node:assert/strict'
import test from 'node:test'
import { createRequire } from 'node:module'
import * as React from 'react'
import { categoryRowWheelDelta } from '../src/features/sessions/category-row-wheel.ts'
import { createMarkdownDom } from './helpers/markdown-dom.ts'
import { createSourceLoader, fakeTranslation } from './helpers/load-source.ts'

const overflow = { scrollLeft: 40, scrollWidth: 1400, clientWidth: 480 }

test('vertical wheel pans the category row and releases when it cannot move', () => {
  assert.equal(categoryRowWheelDelta({ ...overflow, deltaX: 0, deltaY: 120, deltaMode: 0 }), 360, '上下滚轮按三倍像素翻，一格不能只挪原像素')
  assert.equal(categoryRowWheelDelta({ ...overflow, scrollLeft: 200, deltaX: 0, deltaY: -30, deltaMode: 0 }), -90)
  assert.equal(categoryRowWheelDelta({ ...overflow, scrollLeft: 900, deltaX: 0, deltaY: 80, deltaMode: 0 }), 20, '只翻到最右，不超出')
  assert.equal(categoryRowWheelDelta({ ...overflow, scrollLeft: 920, deltaX: 0, deltaY: 40, deltaMode: 0 }), undefined, '已经在最右，把向下滚动交回页面')
  assert.equal(categoryRowWheelDelta({ ...overflow, scrollLeft: 0, deltaX: 0, deltaY: -40, deltaMode: 0 }), undefined, '已经在最左，把向上滚动交回页面')
  assert.equal(categoryRowWheelDelta({ ...overflow, scrollLeft: 0.4, deltaX: 0, deltaY: -40, deltaMode: 0 }), undefined, '不足 1px 的残留不当成还能翻')
  assert.equal(categoryRowWheelDelta({ scrollLeft: 0, scrollWidth: 480, clientWidth: 480, deltaX: 0, deltaY: 120, deltaMode: 0 }), undefined, '一排放得下时不拦截')
  assert.equal(categoryRowWheelDelta({ ...overflow, deltaX: 90, deltaY: 20, deltaMode: 0 }), undefined, '左右滚轮交给浏览器')
  assert.equal(categoryRowWheelDelta({ ...overflow, deltaX: 12, deltaY: 40, deltaMode: 0 }), 132, '斜向滚轮里的横向分量一起翻，纵向仍按三倍')
  assert.equal(categoryRowWheelDelta({ ...overflow, deltaX: 0, deltaY: 3, deltaMode: 1 }), 144, '按行上报的滚轮换成足够的像素')
  assert.equal(categoryRowWheelDelta({ ...overflow, deltaX: 0, deltaY: 1, deltaMode: 2 }), 480, '按页上报的滚轮翻过一屏宽度')
  assert.equal(categoryRowWheelDelta({ ...overflow, deltaX: 0, deltaY: 120, deltaMode: 0, ctrlKey: true }), undefined)
  assert.equal(categoryRowWheelDelta({ ...overflow, deltaX: 0, deltaY: 120, deltaMode: 0, metaKey: true }), undefined)
  assert.equal(categoryRowWheelDelta({ ...overflow, deltaX: Number.NaN, deltaY: 20, deltaMode: 0 }), undefined)
  assert.equal(categoryRowWheelDelta({ ...overflow, scrollLeft: Number.NaN, deltaX: 0, deltaY: 20, deltaMode: 0 }), undefined)
})

test('a vertical wheel over the category buttons scrolls sideways without taking the page', async t => {
  const dom = createMarkdownDom()
  const { createRoot } = createRequire(import.meta.url)('react-dom/client')
  const loader = createSourceLoader({
    '@/features/sessions/store': { useSessions: () => null },
    '@hugeicons/react': { HugeiconsIcon: () => null },
    '@hugeicons/core-free-icons': {},
    'react-i18next': fakeTranslation(),
  })
  const { DesignCategoryPicker } = loader.load(loader.source('features/sessions/DesignTaskPicker.tsx'))
  const container = document.createElement('div')
  document.body.append(container)
  const root = createRoot(container)
  t.after(async () => { await React.act(async () => root.unmount()); container.remove(); dom.close() })
  await React.act(async () => root.render(React.createElement(DesignCategoryPicker, { onPrimaryChange() {} })))
  const row = container.querySelector<HTMLDivElement>('.design-category-row')!
  const poster = [...row.querySelectorAll('button')].find(button => button.textContent === 'design.posterDesign')!
  Object.defineProperty(row, 'scrollWidth', { configurable: true, value: 1400 })
  Object.defineProperty(row, 'clientWidth', { configurable: true, value: 480 })
  row.scrollLeft = 40

  const down = new window.WheelEvent('wheel', { bubbles: true, cancelable: true, deltaY: 100 })
  poster.dispatchEvent(down)
  assert.equal(down.defaultPrevented, true, '指针停在按钮上，向下滚也要拦住页面')
  assert.equal(row.scrollLeft, 340, '向下滚应看到右边的分类')

  const sideways = new window.WheelEvent('wheel', { bubbles: true, cancelable: true, deltaX: 80, deltaY: 10 })
  row.dispatchEvent(sideways)
  assert.equal(sideways.defaultPrevented, false, '左右滚轮仍交给浏览器')
  assert.equal(row.scrollLeft, 340)

  row.scrollLeft = 920
  const pastEnd = new window.WheelEvent('wheel', { bubbles: true, cancelable: true, deltaY: 40 })
  row.dispatchEvent(pastEnd)
  assert.equal(pastEnd.defaultPrevented, false, '翻到最右后，向下滚交回页面')
  assert.equal(row.scrollLeft, 920)

  const back = new window.WheelEvent('wheel', { bubbles: true, cancelable: true, deltaY: -50 })
  row.dispatchEvent(back)
  assert.equal(back.defaultPrevented, true)
  assert.equal(row.scrollLeft, 770, '向上滚回到左边')

  Object.defineProperty(row, 'scrollWidth', { configurable: true, value: 480 })
  const fitted = new window.WheelEvent('wheel', { bubbles: true, cancelable: true, deltaY: 120 })
  row.dispatchEvent(fitted)
  assert.equal(fitted.defaultPrevented, false, '一排放得下时不拦截页面滚动')

  Object.defineProperty(row, 'scrollWidth', { configurable: true, value: 1400 })
  const zoom = new window.WheelEvent('wheel', { bubbles: true, cancelable: true, ctrlKey: true, deltaY: -80 })
  const beforeZoom = row.scrollLeft
  row.dispatchEvent(zoom)
  assert.equal(zoom.defaultPrevented, false, 'Ctrl 加滚轮留给缩放')
  assert.equal(row.scrollLeft, beforeZoom)
})
