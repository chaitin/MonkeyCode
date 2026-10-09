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
