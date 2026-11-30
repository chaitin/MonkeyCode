/**
 * [INPUT]: 读取图片标注几何、命中检测与导出绘制函数。
 * [OUTPUT]: 校验图文标注的移动、分段擦除、文字墨迹位置与绘制。
 * [POS]: 标注几何的独立回归，保留原图与输入标注。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
import assert from 'node:assert/strict'
import test from 'node:test'
import { brushFromPoints, eraseMarkups, hitTestMarkup, markupTextBaseline, moveMarkup, paintImageMarkups, shapeFromDrag, textMarkupAt } from '../src/features/design-canvas/image-markups.ts'

const label = textMarkupAt({ x: 0.2, y: 0.3 }, '新品', '#111111', 48, 800, 600, 'label-1')!

test('marks can be hit, moved and painted without changing the source image', () => {
  const brush = brushFromPoints([{ x: 0.1, y: 0.1 }, { x: 0.4, y: 0.2 }], '#E23D3D', 8, 800, 600, 'stroke-1')!
  const box = shapeFromDrag('rectangle', { x: 0.5, y: 0.5 }, { x: 0.8, y: 0.7 }, '#2563EB', 4, 800, 600, 'box-1')!
  const marks = [brush, box, label]
  assert.equal(hitTestMarkup(marks, { x: 0.25, y: 0.35 }, 800, 600), 'label-1')
  assert.equal(hitTestMarkup(marks, { x: 0.12, y: 0.11 }, 800, 600), 'stroke-1')
  const moved = moveMarkup(label, 0.1, 0)
  assert.ok(moved?.kind === 'text' && Math.abs(moved.x - 0.3) < 1e-9)
  assert.ok(label.kind === 'text')
  assert.equal(label.x, 0.2)
  const calls: string[] = []
  const context = {
    save: () => calls.push('save'),
    restore: () => calls.push('restore'),
    beginPath: () => calls.push('beginPath'),
    moveTo: () => calls.push('moveTo'),
    lineTo: () => calls.push('lineTo'),
    closePath: () => calls.push('closePath'),
    arc: () => calls.push('arc'),
    ellipse: () => calls.push('ellipse'),
    rect: () => calls.push('rect'),
    clip: () => calls.push('clip'),
    stroke: () => calls.push('stroke'),
    fill: () => calls.push('fill'),
    fillText: (text: string) => calls.push(`fillText:${text}`),
    strokeStyle: '', fillStyle: '', lineWidth: 0, lineCap: 'round' as CanvasLineCap, lineJoin: 'round' as CanvasLineJoin, font: '', textAlign: 'left' as CanvasTextAlign, textBaseline: 'top' as CanvasTextBaseline, globalAlpha: 1,
  }
  paintImageMarkups(context, marks, 800, 600)
  assert.ok(calls.includes('stroke'))
  assert.ok(calls.includes('fillText:\u2068新品\u2069'))
  assert.equal(label.kind === 'text' && label.text, '新品')
  assert.equal(shapeFromDrag('arrow', { x: 0.1, y: 0.1 }, { x: 0.1001, y: 0.1001 }, '#000000', 4, 800, 600), undefined)
})

test('eraser removes only the part it passes through', () => {
  const brush = brushFromPoints([{ x: 0.1, y: 0.5 }, { x: 0.9, y: 0.5 }], '#E23D3D', 8, 800, 400, 'stroke-1')!
  const split = eraseMarkups([brush], [{ x: 0.5, y: 0.5 }], 24, 800, 400).filter(mark => mark.kind === 'brush')
  assert.equal(split.length, 2)
  assert.ok(split.every(mark => mark.kind === 'brush' && mark.points.every(point => Math.abs(point.x - 0.5) > 0.02)))
  const label = textMarkupAt({ x: 0.1, y: 0.1 }, '新品上市', '#111111', 40, 400, 200, 'label-1')!
  const text = eraseMarkups([label], [{ x: 0.1 + 40 / 400, y: 0.1 + 10 / 200 }], 18, 400, 200).filter(mark => mark.kind === 'text')
  assert.ok(text.every(mark => mark.kind !== 'text' || !mark.text.includes('品') || mark.text !== '新品上市'))
  assert.equal(eraseMarkups([brush], [{ x: 0.5, y: 0.9 }], 4, 800, 400).length, 1)
})

test('text ink sits flush left with equal top and bottom margin', () => {
  const label = textMarkupAt({ x: 0.1, y: 0.2 }, '你好', '#E23D3D', 40, 400, 200, 'label-1')!
  assert.equal(label.kind, 'text')
  if (label.kind !== 'text') return
  const boxHeight = label.height * 200
  const ascent = 33
  const descent = 4
  const left = -1.5
  let painted: { x: number; y: number; baseline: CanvasTextBaseline } | undefined
  const context = {
    save() {}, restore() {}, beginPath() {}, moveTo() {}, lineTo() {}, closePath() {}, arc() {}, ellipse() {}, rect() {}, clip() {}, stroke() {}, fill() {},
    fillText(_text: string, x: number, y: number) { painted = { x, y, baseline: context.textBaseline } },
    measureText: () => ({ actualBoundingBoxAscent: ascent, actualBoundingBoxDescent: descent, actualBoundingBoxLeft: left }),
    strokeStyle: '', fillStyle: '', lineWidth: 0, lineCap: 'round' as CanvasLineCap, lineJoin: 'round' as CanvasLineJoin, font: '', textAlign: 'left' as CanvasTextAlign, textBaseline: 'alphabetic' as CanvasTextBaseline, globalAlpha: 1,
  }
  paintImageMarkups(context, [label], 400, 200)
  const inkTop = label.y * 200 + (boxHeight - ascent - descent) / 2
  assert.equal(painted?.baseline, 'alphabetic')
  assert.equal(painted?.x, label.x * 400 + left)
  assert.equal(painted?.y, label.y * 200 + markupTextBaseline(boxHeight, { ascent, descent }))
  assert.ok(Math.abs((inkTop - label.y * 200) - (label.y * 200 + boxHeight - (inkTop + ascent + descent))) < 1e-6)
})

test('text shorter than one character is not stored', () => {
  assert.equal(textMarkupAt({ x: 0.2, y: 0.2 }, '   ', '#111111', 32, 400, 400), undefined)
})
