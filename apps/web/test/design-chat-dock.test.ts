/**
 * [INPUT]: DesignChatDock、设计分栏样式与隔离 DOM 夹具。
 * [OUTPUT]: 验证四边停靠、宽高调整、指针结束后的尺寸提交与拖动遮罩清理。
 * [POS]: 设计对话分栏交互回归；真实浏览器另外验证抓手的可见范围和命中区域。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { createElement, act } from 'react'
import { createMarkdownDom } from './helpers/markdown-dom.ts'
import { createSourceLoader } from './helpers/load-source.ts'

test('the chat width resize grip is vertically centered on the full panel', () => {
  const css = readFileSync(new URL('../src/features/design-canvas/design-canvas.css', import.meta.url), 'utf8')
  const handle = css.match(/\.design-chat-resize-handle\s*\{([^}]+)\}/)![1]!
  const top = Number(handle.match(/\btop:\s*([\d.]+)px/)![1])
  const bottom = Number(handle.match(/\bbottom:\s*([\d.]+)px/)![1])
  assert.equal(top, bottom, 'unequal vertical insets shift the grip away from the panel midpoint')
  assert.match(css, /\.design-chat-resize-handle::after\s*\{[^}]*top:\s*50%[^}]*transform:\s*translateY\(-50%\)/)
})

test('clicking the chat dock button reveals a grip that can move the panel', async (t) => {
  const dom = createMarkdownDom()
  const { createRoot } = await import('react-dom/client')
  const loader = createSourceLoader({})
  const { DesignChatDock } = loader.load(loader.source('pages/DesignChatDock.tsx'))
  const sides: string[] = []
  const container = document.createElement('div')
  container.className = 'design-session-body'
  container.getBoundingClientRect = () => ({ left: 0, top: 0, width: 1000, height: 800, right: 1000, bottom: 800, x: 0, y: 0, toJSON() {} })
  const chat = document.createElement('div')
  chat.className = 'design-session-chat'
  container.append(chat)
  document.body.append(container)
  const root = createRoot(chat)
  t.after(async () => {
    await act(async () => root.unmount())
    dom.close()
  })
  await act(async () => root.render(createElement(DesignChatDock, { side: 'right', onSideChange: (side: string) => sides.push(side), onWidthChange: () => {} })))
  const handle = container.querySelector<HTMLButtonElement>('.design-chat-dock-handle')
  assert.ok(handle, '六个点抓手直接显示')

  const pointer = (type: string, x: number, y: number) => {
    const event = new window.Event(type, { bubbles: true })
    Object.defineProperties(event, { button: { value: 0 }, pointerId: { value: 1 }, clientX: { value: x }, clientY: { value: y } })
    return event
  }
  await act(async () => {
    handle.dispatchEvent(pointer('pointerdown', 800, 20))
    handle.dispatchEvent(pointer('pointermove', 120, 40))
    const chat = container.querySelector<HTMLElement>('.design-session-chat')
    assert.equal(container.classList.contains('is-docking'), true)
    assert.equal(container.style.getPropertyValue('--design-chat-dock-preview-x'), '120px')
    assert.equal(chat?.style.position, 'fixed')
    assert.equal(handle.style.position, '')
    handle.dispatchEvent(pointer('pointerup', 120, 40))
  })
  assert.deepEqual(sides, ['left'])
  assert.equal(container.classList.contains('is-docking'), false)
  assert.equal(document.querySelector('.design-chat-drag-shield'), null)
  assert.equal(container.querySelector<HTMLElement>('.design-session-chat')?.style.position, '')
  assert.ok(container.querySelector('.design-chat-dock-handle'), '拖动后保留六个点抓手')
})

test('dragging the panel edge resizes and commits the chat width', async (t) => {
  const dom = createMarkdownDom()
  const { createRoot } = await import('react-dom/client')
  const loader = createSourceLoader({})
  const { DesignChatDock } = loader.load(loader.source('pages/DesignChatDock.tsx'))
  const widths: number[] = []
  const container = document.createElement('div')
  container.className = 'design-session-body'
  container.getBoundingClientRect = () => ({ left: 0, top: 0, width: 1200, height: 800, right: 1200, bottom: 800, x: 0, y: 0, toJSON() {} })
  const chat = document.createElement('div')
  chat.className = 'design-session-chat'
  chat.getBoundingClientRect = () => ({ left: 700, top: 0, width: 500, height: 800, right: 1200, bottom: 800, x: 700, y: 0, toJSON() {} })
  container.append(chat)
  document.body.append(container)
  const root = createRoot(chat)
  t.after(async () => {
    await act(async () => root.unmount())
    dom.close()
  })
  await act(async () => root.render(createElement(DesignChatDock, { side: 'right', width: 500, onSideChange: () => {}, onWidthChange: (width: number) => widths.push(width) })))
  const handle = container.querySelector<HTMLElement>('.design-chat-resize-handle')
  assert.ok(handle)
  const pointer = (type: string, x: number) => {
    const event = new window.Event(type, { bubbles: true })
    Object.defineProperties(event, { button: { value: 0 }, pointerId: { value: 2 }, clientX: { value: x }, clientY: { value: 200 } })
    return event
  }
  await act(async () => {
    handle.dispatchEvent(pointer('pointerdown', 700))
    handle.dispatchEvent(pointer('pointermove', 620))
    assert.equal(chat.style.width, '580px')
    handle.dispatchEvent(pointer('pointerup', 620))
  })
  assert.deepEqual(widths, [580])
  assert.equal(document.querySelector('.design-chat-resize-shield'), null)
})

test('dragging the grip toward the top or bottom docks a full-width band', async (t) => {
  const dom = createMarkdownDom()
  const { createRoot } = await import('react-dom/client')
  const loader = createSourceLoader({})
  const { DesignChatDock } = loader.load(loader.source('pages/DesignChatDock.tsx'))
  const sides: string[] = []
  const container = document.createElement('div')
  container.className = 'design-session-body'
  container.getBoundingClientRect = () => ({ left: 0, top: 0, width: 1000, height: 800, right: 1000, bottom: 800, x: 0, y: 0, toJSON() {} })
  const chat = document.createElement('div')
  chat.className = 'design-session-chat'
  chat.getBoundingClientRect = () => ({ left: 580, top: 8, width: 400, height: 760, right: 980, bottom: 768, x: 580, y: 8, toJSON() {} })
  container.append(chat)
  document.body.append(container)
  const root = createRoot(chat)
  t.after(async () => {
    await act(async () => root.unmount())
    dom.close()
  })
  await act(async () => root.render(createElement(DesignChatDock, { side: 'right', width: 400, height: 360, onSideChange: (side: string) => sides.push(side), onWidthChange: () => {} })))
  const handle = container.querySelector<HTMLButtonElement>('.design-chat-dock-handle')
  assert.ok(handle)
  const pointer = (type: string, x: number, y: number) => {
    const event = new window.Event(type, { bubbles: true })
    Object.defineProperties(event, { button: { value: 0 }, pointerId: { value: 3 }, clientX: { value: x }, clientY: { value: y } })
    return event
  }
  await act(async () => {
    handle.dispatchEvent(pointer('pointerdown', 800, 30))
    handle.dispatchEvent(pointer('pointermove', 160, 36))
    assert.equal(container.getAttribute('data-dock-preview'), 'left', '抓手贴着顶边横拖，仍应预览左侧')
    handle.dispatchEvent(pointer('pointerup', 160, 36))
  })
  assert.deepEqual(sides, ['left'])

  await act(async () => {
    handle.dispatchEvent(pointer('pointerdown', 800, 30))
    handle.dispatchEvent(pointer('pointermove', 500, -200))
    assert.equal(container.getAttribute('data-dock-preview'), 'top')
    assert.equal(container.style.getPropertyValue('--design-chat-dock-preview-band'), '360px')
    handle.dispatchEvent(pointer('pointerup', 500, -200))
  })
  assert.deepEqual(sides, ['left', 'top'])

  await act(async () => {
    handle.dispatchEvent(pointer('pointerdown', 800, 30))
    handle.dispatchEvent(pointer('pointermove', 500, 340))
    assert.equal(container.getAttribute('data-dock-preview'), 'bottom')
    handle.dispatchEvent(pointer('pointerup', 500, 340))
  })
  assert.deepEqual(sides, ['left', 'top', 'bottom'])
  assert.equal(container.hasAttribute('data-dock-preview'), false)
})

test('dragging the lower edge of a top-docked chat changes its height', async (t) => {
  const dom = createMarkdownDom()
  const { createRoot } = await import('react-dom/client')
  const loader = createSourceLoader({})
  const { DesignChatDock } = loader.load(loader.source('pages/DesignChatDock.tsx'))
  const heights: number[] = []
  const container = document.createElement('div')
  container.className = 'design-session-body'
  container.getBoundingClientRect = () => ({ left: 0, top: 0, width: 1000, height: 800, right: 1000, bottom: 800, x: 0, y: 0, toJSON() {} })
  const chat = document.createElement('div')
  chat.className = 'design-session-chat'
  chat.getBoundingClientRect = () => ({ left: 0, top: 0, width: 1000, height: 360, right: 1000, bottom: 360, x: 0, y: 0, toJSON() {} })
  container.append(chat)
  document.body.append(container)
  const root = createRoot(chat)
  t.after(async () => {
    await act(async () => root.unmount())
    dom.close()
  })
  await act(async () => root.render(createElement(DesignChatDock, { side: 'top', width: 400, height: 360, onSideChange: () => {}, onWidthChange: () => {}, onHeightChange: (height: number) => heights.push(height) })))
  const handle = container.querySelector<HTMLElement>('.design-chat-resize-handle')
  assert.equal(handle?.getAttribute('aria-orientation'), 'horizontal')
  const pointer = (type: string, y: number) => {
    const event = new window.Event(type, { bubbles: true })
    Object.defineProperties(event, { button: { value: 0 }, pointerId: { value: 4 }, clientX: { value: 200 }, clientY: { value: y } })
    return event
  }
  await act(async () => {
    handle?.dispatchEvent(pointer('pointerdown', 360))
    handle?.dispatchEvent(pointer('pointermove', 440))
    assert.equal(chat.style.height, '440px')
    handle?.dispatchEvent(pointer('pointerup', 440))
  })
  assert.deepEqual(heights, [440])
  assert.equal(document.querySelector('.design-chat-resize-shield'), null)
})
