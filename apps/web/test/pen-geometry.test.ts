import test from 'node:test'
import assert from 'node:assert/strict'
import { createRequire } from 'node:module'
import * as React from 'react'
import { createMarkdownDom } from './helpers/markdown-dom.ts'
import { createSourceLoader } from './helpers/load-source.ts'
import { bezierPath, mirrorHandle, moveBezierAnchor } from '../src/features/design-canvas/pen-geometry.ts'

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
