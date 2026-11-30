/**
 * [INPUT]: 真实宫格选择器、原图分割线、React DOM 与桌面离线词表。
 * [OUTPUT]: 验证打开菜单时切换语言保留预览，阿语按原图方向选取行列和拖动分割线。
 * [POS]: 画布切片工具回归；界面文字和图像坐标在同一次交互中核对。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import * as React from 'react'
import { createSourceLoader, initTestI18n } from './helpers/load-source.ts'
import { createMarkdownDom } from './helpers/markdown-dom.ts'

test('grid preview and a divider keep their image coordinates when switching to Arabic', async t => {
  const dom = createMarkdownDom()
  const i18n = await initTestI18n('ja-JP', 'ar')
  const { createRoot } = await import('react-dom/client')
  const loader = createSourceLoader({
    '@hugeicons/react': { HugeiconsIcon: () => null },
    '@hugeicons/core-free-icons': {},
    '@monkeyai/ui/components/popover': {
      Popover: ({ children }: React.PropsWithChildren) => children,
      PopoverTrigger: ({ render, children }: React.PropsWithChildren<{ render: React.ReactElement }>) => React.cloneElement(render, {}, children),
      PopoverContent: ({ children }: React.PropsWithChildren) => children,
    },
  })
  const { GridSizePicker } = loader.load(loader.source('features/design-canvas/GridSizePicker.tsx'))
  const { GridSliceSelection } = loader.load(loader.source('features/design-canvas/GridSliceSelection.tsx'))
  const sizes: number[][] = [], changes: unknown[] = []
  const container = document.createElement('div')
  document.body.append(container)
  const root = createRoot(container)
  t.after(async () => { await React.act(async () => root.unmount()); dom.close() })
  await React.act(async () => root.render(React.createElement(React.Fragment, null,
    React.createElement(GridSizePicker, { columns: 2, rows: 2, onChange: (...size: number[]) => sizes.push(size) }),
    React.createElement(GridSliceSelection, { node: { width: 400, height: 200 }, columns: [.5], rows: [.5], scale: 1,
      onChange: (axis: string, lines: number[]) => changes.push([axis, lines]) }),
  )))
  const cells = container.querySelector<HTMLElement>('.design-grid-picker-cells')!
  const divider = container.querySelector<HTMLElement>('.is-column')!
  cells.getBoundingClientRect = () => ({ left: 0, top: 0, width: 100, height: 100 }) as DOMRect
  cells.setPointerCapture = divider.setPointerCapture = () => {}
  const pointer = (target: HTMLElement, type: string, x: number, y: number) => React.act(async () => {
    const event = new window.MouseEvent(type, { bubbles: true, button: 0, clientX: x, clientY: y })
    Object.defineProperty(event, 'pointerId', { value: 1 })
    target.dispatchEvent(event)
  })
  await pointer(cells, 'pointerdown', 92, 44)
  await React.act(async () => { await i18n.changeLanguage('ar') })
  assert.equal(cells.dir, 'ltr')
  assert.equal(cells.getAttribute('aria-label'), i18n.t('imageGrid.drag'))
  const digits = new Intl.NumberFormat('ar')
  assert.ok(container.querySelector('.design-grid-picker-caption')?.textContent?.includes(digits.format(4) + '×' + digits.format(2)))
  assert.equal(divider.getAttribute('aria-label'), i18n.t('imageGrid.column', { index: digits.format(1) }))
  assert.deepEqual(sizes, [])
  await pointer(cells, 'pointerup', 92, 44)
  assert.deepEqual(sizes, [[4, 2]])
  await pointer(divider, 'pointerdown', 200, 50)
  await pointer(divider, 'pointermove', 260, 50)
  assert.deepEqual(changes, [['columns', [.65]]])
})
