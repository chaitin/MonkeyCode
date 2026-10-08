import { test } from 'node:test'
import assert from 'node:assert/strict'
import { createRequire } from 'node:module'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'

const require = createRequire(import.meta.url)
const ts = require('typescript')
const desktop = fileURLToPath(new URL('../src/main/', import.meta.url))
const code = ts.transpileModule(readFileSync(join(desktop, 'preview-page-turn.ts'), 'utf8'), { compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 } }).outputText
const module = { exports: {} }
new Function('require', 'exports', 'module', code)(require, module.exports, module)
const { previewPageTurn, consumePreviewPageTurn } = module.exports

test('arrow and space page turns keep arriving after the first key', () => {
  assert.equal(previewPageTurn({ type: 'rawKeyDown', key: 'ArrowRight' }), 1)
  assert.equal(previewPageTurn({ type: 'rawKeyDown', key: 'ArrowDown' }), 1)
  assert.equal(previewPageTurn({ type: 'rawKeyDown', key: 'ArrowLeft' }), -1)
  assert.equal(previewPageTurn({ type: 'rawKeyDown', key: 'ArrowUp' }), -1)
  assert.equal(previewPageTurn({ type: 'rawKeyDown', key: ' ' }), 1)
  assert.equal(previewPageTurn({ type: 'rawKeyDown', key: 'Space' }), 1)
  assert.equal(previewPageTurn({ type: 'keyDown', key: 'Right' }), 1)
  assert.equal(previewPageTurn({ type: 'keyDown', key: 'ArrowLeft' }), -1)
  assert.equal(previewPageTurn({ type: 'keyDown', key: 'Unidentified', code: 'Space' }), 1)
  assert.equal(previewPageTurn({ type: 'keyDown', key: 'ArrowRight' }), 1, 'Electron may report before-input-event as keyDown')
  assert.equal(previewPageTurn({ type: 'rawKeyDown', key: 'ArrowRight', meta: true }), null)
  assert.equal(consumePreviewPageTurn({ type: 'rawKeyDown', key: 'ArrowRight' }), 1, 'some Electron versions only report rawKeyDown')
  assert.equal(consumePreviewPageTurn({ type: 'keyDown', key: 'ArrowRight' }), 1)
  assert.equal(consumePreviewPageTurn({ type: 'keyDown', key: 'ArrowRight', isAutoRepeat: true }), 1)
  assert.equal(consumePreviewPageTurn({ type: 'keyDown', key: 'ArrowLeft' }), -1)
})
