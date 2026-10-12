import assert from 'node:assert/strict'
import test from 'node:test'
import { canvasContextActions, revealContainerLabel } from '../src/features/design-canvas/canvas-context-menu.ts'

test('canvas context actions follow single and multi-selection rules', () => {
  assert.deepEqual(canvasContextActions(1), ['copy', 'rename', 'reveal', 'delete'])
  assert.deepEqual(canvasContextActions(2), ['copy', 'delete'])
  assert.deepEqual(canvasContextActions(8), ['copy', 'delete'])
})

test('reveal action uses the native file manager name', () => {
  assert.equal(revealContainerLabel('darwin'), '在 Finder 中打开')
  assert.equal(revealContainerLabel('win32'), '在文件资源管理器中打开')
  assert.equal(revealContainerLabel('linux'), '在文件管理器中打开')
})
