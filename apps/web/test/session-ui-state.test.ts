import { test } from 'node:test'
import assert from 'node:assert/strict'
import { createSourceLoader } from './helpers/load-source.ts'

test('session ui state keeps the last chat, canvas, and workspace for that session only', () => {
  const { readSessionUiState, writeSessionUiState, canvasOffsetForView } = createSourceLoader({}).load(createSourceLoader({}).source('shared/session-ui-state.ts'))
  const memory = new Map<string, string>()
  const previous = Object.getOwnPropertyDescriptor(globalThis, 'localStorage')
  Object.defineProperty(globalThis, 'localStorage', {
    configurable: true,
    value: { getItem: (key: string) => memory.get(key) ?? null, setItem: (key: string, value: string) => memory.set(key, value) },
  })
  try {
    writeSessionUiState('left-session', { designChatSide: 'left', designChatWidth: 480.4, designChatCollapsed: true, designSurface: 'browser', canvasView: { mode: 'custom', scale: 1.5, centerX: 40, centerY: -20 }, workspaceOpen: true, workspaceTab: 'browser', browserBackend: 'embedded', browserUrl: 'https://baike.baidu.com' })
    writeSessionUiState('other', { designChatSide: 'right', workspaceOpen: false })
    assert.deepEqual(readSessionUiState('left-session'), {
      designChatSide: 'left',
      designChatWidth: 480,
      designChatCollapsed: true,
      designSurface: 'browser',
      canvasView: { mode: 'custom', scale: 1.5, centerX: 40, centerY: -20 },
      workspaceOpen: true,
      workspaceTab: 'browser',
      browserBackend: 'embedded',
      browserUrl: 'https://baike.baidu.com',
    })
    assert.equal(readSessionUiState('other').workspaceOpen, false)
    writeSessionUiState('left-session', { canvasView: { mode: 'custom', scale: 9, centerX: 1, centerY: 2 }, browserUrl: 'file:///secret', workspaceTab: 'nope' as 'files' })
    const kept = readSessionUiState('left-session')
    assert.equal(kept.canvasView?.scale, undefined)
    assert.equal(kept.browserUrl, undefined)
    assert.equal(kept.workspaceTab, undefined)
    assert.equal(kept.designChatSide, 'left')
    writeSessionUiState('band', { designChatSide: 'top', designChatHeight: 360.4, designChatWidth: 480 })
    assert.equal(readSessionUiState('band').designChatSide, 'top')
    assert.equal(readSessionUiState('band').designChatHeight, 360)
    assert.equal(readSessionUiState('band').designChatWidth, 480)
    writeSessionUiState('band', { designChatSide: 'middle' as 'top', designChatHeight: 80 })
    assert.equal(readSessionUiState('band').designChatSide, undefined)
    assert.equal(readSessionUiState('band').designChatHeight, undefined)
    assert.equal(readSessionUiState('band').designChatWidth, 480, '无效高度不能清掉左右宽度')
    assert.deepEqual(canvasOffsetForView({ mode: 'custom', scale: 2, centerX: 10, centerY: 30 }, { width: 200, height: 100 }), { scale: 2, x: 80, y: 50 - 60 })
    assert.equal(canvasOffsetForView({ mode: 'fit' }, { width: 200, height: 100 }), null)
    writeSessionUiState('giant', { canvasView: { mode: 'custom', scale: .000604, centerX: 500000, centerY: 500000 } })
    const giant = readSessionUiState('giant').canvasView!
    assert.equal(giant.scale, .000604, '超大节点的合适视图在重开会话后不能丢失')
    assert.equal(canvasOffsetForView(giant, { width: 1000, height: 700 })?.scale, .000604)
    writeSessionUiState('invalid', { canvasView: { mode: 'custom', scale: 0 } })
    assert.equal(readSessionUiState('invalid').canvasView?.scale, undefined)
  } finally {
    if (previous) Object.defineProperty(globalThis, 'localStorage', previous)
    else delete (globalThis as { localStorage?: unknown }).localStorage
  }
})
