import { test } from 'node:test'
import assert from 'node:assert/strict'
import { CANVAS_COOL, CANVAS_WARM, canvasBackgroundVars, canvasMarkColor, readCanvasAppearance, writeCanvasAppearance } from '../src/features/design-canvas/canvas-appearance.ts'

test('canvas appearance persists per session and ignores invalid values', () => {
  const memory = new Map<string, string>()
  const previous = Object.getOwnPropertyDescriptor(globalThis, 'localStorage')
  Object.defineProperty(globalThis, 'localStorage', {
    configurable: true,
    value: { getItem: (key: string) => memory.get(key) ?? null, setItem: (key: string, value: string) => memory.set(key, value) },
  })
  try {
    assert.deepEqual(readCanvasAppearance('s1'), { pattern: 'dots', tone: 'default' })
    writeCanvasAppearance('s1', { pattern: 'grid', tone: 'custom', color: '#112233' })
    assert.deepEqual(readCanvasAppearance('s1'), { pattern: 'grid', tone: 'custom', color: '#112233' })
    assert.deepEqual(readCanvasAppearance('s2'), { pattern: 'dots', tone: 'default' })
    memory.set('monkeyai.canvas-appearance.s3', JSON.stringify({ pattern: 'nope', tone: 'custom' }))
    assert.deepEqual(readCanvasAppearance('s3'), { pattern: 'dots', tone: 'default' })
  } finally {
    if (previous) Object.defineProperty(globalThis, 'localStorage', previous)
    else delete (globalThis as { localStorage?: unknown }).localStorage
  }
})

test('named canvas colors override the theme background and keep marks visible', () => {
  assert.deepEqual(canvasBackgroundVars({ pattern: 'dots', tone: 'default' }), {})
  assert.equal(canvasBackgroundVars({ pattern: 'solid', tone: 'warm' })['--canvas-bg'], CANVAS_WARM)
  assert.equal(canvasBackgroundVars({ pattern: 'grid', tone: 'cool' })['--canvas-bg'], CANVAS_COOL)
  assert.match(canvasMarkColor(CANVAS_WARM), /28 28 28/)
  assert.match(canvasMarkColor('#1E2126'), /255 255 255/)
})
