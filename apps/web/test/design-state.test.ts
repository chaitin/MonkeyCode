/**
 * [INPUT]: 依赖 design-state 的设计会话转换函数与运行时载荷夹具。
 * [OUTPUT]: 验证未指定设计类型时保留画布，未初始化画布时不创建设计状态。
 * [POS]: test 的设计状态回归入口；约束运行时载荷到画布状态的转换。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { designFromPayload } from '../src/entities/design-canvas/design-state.ts'

test('an untyped design payload remains a design session with an editable canvas', () => {
  const design = designFromPayload({
    canvasId: 'canvas-1',
    localDesignPath: '.monkeyai/design/canvas-1',
    templateRef: null,
    designSystemRef: null,
    mediaModelId: null,
  }, 'session-1')

  assert.ok(design)
  assert.equal(design.designType, undefined)
  assert.equal(design.designTypeSource, undefined)
  assert.equal(design.canvasId, 'canvas-1')
  assert.equal(design.localDesignPath, '.monkeyai/design/canvas-1')
})

test('a payload without an initialized canvas is not a design session', () => {
  assert.equal(designFromPayload({ templateRef: null }, 'session-1'), undefined)
})
