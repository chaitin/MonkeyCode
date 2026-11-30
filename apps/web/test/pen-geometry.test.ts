/**
 * [INPUT]: 真实贝塞尔几何、钢笔覆盖层、窗口词表与模拟指针。
 * [OUTPUT]: 验证锚点拖动、边缘吸附、闭合与手柄坐标。
 * [POS]: 桌面钢笔选区回归，覆盖图片边界内外的指针事件。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
import test, { before } from 'node:test'
import assert from 'node:assert/strict'
import { createRequire } from 'node:module'
import * as React from 'react'
import { createMarkdownDom } from './helpers/markdown-dom.ts'
import { createSourceLoader, initTestI18n } from './helpers/load-source.ts'
import { bezierPath, clampHandle, mirrorHandle, moveBezierAnchor, penOverlayFrame, snapEdgeAnchor } from '../src/features/design-canvas/pen-geometry.ts'

before(async () => { await initTestI18n('zh-CN') })

test('pen geometry mirrors handles and moves a complete anchor', () => {
  const mirrored = mirrorHandle({ x: 0.5, y: 0.5 }, { x: 0.7, y: 0.4 })
  assert.ok(Math.abs(mirrored.x - 0.3) < 1e-12 && Math.abs(mirrored.y - 0.6) < 1e-12)
  const moved = moveBezierAnchor({ point: { x: 0.2, y: 0.2 }, handleIn: { x: 0.1, y: 0.2 }, handleOut: { x: 0.3, y: 0.2 } }, { x: 0.4, y: 0.5 })
  assert.deepEqual(moved.point, { x: 0.4, y: 0.5 })
  assert.ok(Math.abs(moved.handleIn!.x - 0.3) < 1e-12 && moved.handleIn!.y === 0.5)
  assert.deepEqual(moved.handleOut, { x: 0.5, y: 0.5 })
})

test('pen overlay captures blank-area clicks and permits handles outside the image', async (t) => {
  const dom = createMarkdownDom()
  const { createRoot } = createRequire(import.meta.url)('react-dom/client')
  const loader = createSourceLoader({})
  const { PenSelection } = loader.load(loader.source('features/design-canvas/PenSelection.tsx'))
  const container = document.createElement('div')
  document.body.append(container)
  const root = createRoot(container)
  t.after(async () => { await React.act(async () => root.unmount()); dom.close() })
  let anchors: any[] = [], parentPointerDown = 0
  const Harness = () => {
    const [value, setValue] = React.useState<any[]>([])
    anchors = value
    return React.createElement('div', { onPointerDown: () => { parentPointerDown++ } }, React.createElement(PenSelection, {
      node: { id: 'image', type: 'image', source: 'source.png', x: 0, y: 0, width: 100, height: 100, zIndex: 1 },
      anchors: value, closed: false, scale: 1, disabled: false,
      pointAt: (event: any) => ({ x: event.clientX / 100, y: event.clientY / 100 }),
      onChange: setValue, onClose: () => {},
    }))
  }
  await React.act(async () => root.render(React.createElement(Harness)))
  const svg = container.querySelector('svg') as SVGSVGElement
  const hitarea = container.querySelector('.design-pen-hitarea') as SVGRectElement
  ;(svg as any).setPointerCapture = () => {}
  const pointer = (type: string, x: number, y: number, id: number) => {
    const event = new window.MouseEvent(type, { bubbles: true, cancelable: true, button: 0, clientX: x, clientY: y })
    Object.defineProperty(event, 'pointerId', { value: id })
    return event
  }
  await React.act(async () => {
    hitarea.dispatchEvent(pointer('pointerdown', 90, 90, 1))
    svg.dispatchEvent(pointer('pointerup', 90, 90, 1))
  })
  assert.deepEqual(anchors[0].point, { x: 0.9, y: 0.9 }, '透明区域点击应创建锚点')
  assert.equal(parentPointerDown, 0, '钢笔点击不得冒泡成图片容器拖动')
  await React.act(async () => {
    hitarea.dispatchEvent(pointer('pointerdown', 50, 50, 2))
    svg.dispatchEvent(pointer('pointermove', 150, -20, 2))
    svg.dispatchEvent(pointer('pointerup', 150, -20, 2))
  })
  assert.deepEqual(anchors[1].point, { x: 0.5, y: 0.5 })
  assert.deepEqual(anchors[1].handleOut, { x: 1.5, y: -0.2 }, '手柄应允许超出容器')
  assert.deepEqual(anchors[1].handleIn, { x: -0.5, y: 1.2 })
  const box = svg.getAttribute('viewBox')!.split(/[\s,]+/).map(Number)
  assert.ok(box[0]! < 0 && box[1]! < 0, '命中区应伸出图片边缘，贴边才能点上锚点')
  await React.act(async () => {
    hitarea.dispatchEvent(pointer('pointerdown', 104, 40, 3))
    window.dispatchEvent(pointer('pointerup', 104, 40, 3))
  })
  assert.deepEqual(anchors[2].point, { x: 1, y: 0.4 }, '略超出图片的点击应落到边缘')
  await React.act(async () => {
    hitarea.dispatchEvent(pointer('pointerdown', 20, 20, 4))
    window.dispatchEvent(pointer('pointermove', 170, -30, 4))
    window.dispatchEvent(pointer('pointerup', 170, -30, 4))
  })
  assert.deepEqual(anchors[3].point, { x: 0.2, y: 0.2 })
  assert.deepEqual(anchors[3].handleOut, { x: 1.7, y: -0.3 }, '指针离开图片后仍应能拉出手柄')
})

test('closed pen path pulls handles from a corner anchor', async (t) => {
  const dom = createMarkdownDom()
  const { createRoot } = createRequire(import.meta.url)('react-dom/client')
  const loader = createSourceLoader({})
  const { PenSelection } = loader.load(loader.source('features/design-canvas/PenSelection.tsx'))
  const container = document.createElement('div')
  document.body.append(container)
  const root = createRoot(container)
  t.after(async () => { await React.act(async () => root.unmount()); dom.close() })
  const initial = [{ point: { x: 0.2, y: 1 } }, { point: { x: 0.8, y: 1 } }, { point: { x: 0.5, y: 0.2 } }]
  let anchors: any[] = initial
  const Harness = () => {
    const [value, setValue] = React.useState(initial)
    anchors = value
    return React.createElement(PenSelection, {
      node: { id: 'image', type: 'image', source: 'source.png', x: 0, y: 0, width: 100, height: 100, zIndex: 1 },
      anchors: value, closed: true, scale: 1, disabled: false,
      pointAt: (event: any) => ({ x: event.clientX / 100, y: event.clientY / 100 }),
      onChange: setValue, onClose: () => {},
    })
  }
  await React.act(async () => root.render(React.createElement(Harness)))
  const svg = container.querySelector('svg') as SVGSVGElement
  ;(svg as any).setPointerCapture = () => {}
  const anchor = container.querySelector('.design-pen-anchor') as SVGEllipseElement
  const pointer = (type: string, x: number, y: number, id: number) => {
    const event = new window.MouseEvent(type, { bubbles: true, cancelable: true, button: 0, clientX: x, clientY: y })
    Object.defineProperty(event, 'pointerId', { value: id })
    return event
  }
  await React.act(async () => {
    anchor.dispatchEvent(pointer('pointerdown', 20, 100, 1))
    window.dispatchEvent(pointer('pointermove', 20, 140, 1))
    window.dispatchEvent(pointer('pointerup', 20, 140, 1))
  })
  assert.deepEqual(anchors[0].point, { x: 0.2, y: 1 }, '拉手柄时锚点应留在原位')
  assert.deepEqual(anchors[0].handleOut, { x: 0.2, y: 1.4 })
  assert.ok(Math.abs(anchors[0].handleIn.x - 0.2) < 1e-12 && Math.abs(anchors[0].handleIn.y - 0.6) < 1e-12)
})

test('pen overlay reaches past the image edge and snaps borderline clicks onto it', () => {
  const frame = penOverlayFrame({ width: 200, height: 100 }, 1, [{ point: { x: 1, y: 0.5 }, handleOut: { x: 1.4, y: -0.3 } }])
  assert.ok(frame.hit.x < 0 && frame.hit.y < -0.3, '命中区要盖住图片外侧和已拖出的手柄')
  assert.ok(frame.hit.x + frame.hit.width > 1.4)
  assert.deepEqual(snapEdgeAnchor({ x: 1.04, y: 0.02 }, 200, 100, 1), { x: 1, y: 0 })
  assert.deepEqual(snapEdgeAnchor({ x: 0.5, y: 0.5 }, 200, 100, 1), { x: 0.5, y: 0.5 })
  assert.deepEqual(clampHandle({ x: 9, y: -8 }), { x: 5, y: -4 })
})

test('pen geometry emits cubic segments and closes only completed paths', () => {
  const anchors = [
    { point: { x: 0.1, y: 0.2 }, handleOut: { x: 0.2, y: 0.1 } },
    { point: { x: 0.8, y: 0.3 }, handleIn: { x: 0.7, y: 0.2 } },
    { point: { x: 0.5, y: 0.9 } },
  ]
  assert.equal(bezierPath(anchors, false), 'M 0.1 0.2 C 0.2 0.1 0.7 0.2 0.8 0.3 C 0.8 0.3 0.5 0.9 0.5 0.9')
  assert.equal(bezierPath(anchors, true), 'M 0.1 0.2 C 0.2 0.1 0.7 0.2 0.8 0.3 C 0.8 0.3 0.5 0.9 0.5 0.9 C 0.5 0.9 0.1 0.2 0.1 0.2 Z')
})
