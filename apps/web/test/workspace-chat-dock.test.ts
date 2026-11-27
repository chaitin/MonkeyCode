/**
 * [INPUT]: WorkspaceChatDock、共用分栏样式与隔离 DOM 夹具。
 * [OUTPUT]: 验证拖动启动阈值、单击保持布局、Esc/取消/失焦恢复、左右停靠、宽度调整、指针结束后的尺寸提交、内边距约束、窗口缩小后的按键响应与拖动遮罩清理。向上或向下拖动不再改成上下停靠。验证关闭最后一个工具及重开会话时对话可见，并保留有工具时的显隐偏好。
 * [POS]: 统一工作区分栏交互回归；真实浏览器另外验证抓手的可见范围和命中区域。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { createElement, act } from 'react'
import { createMarkdownDom } from './helpers/markdown-dom.ts'
import { createSourceLoader } from './helpers/load-source.ts'

test('the chat width resize grip is vertically centered on the full panel', () => {
  const css = readFileSync(new URL('../src/features/workspace/session-workspace.css', import.meta.url), 'utf8')
  const handle = css.match(/\.workspace-chat-resize-handle\s*\{([^}]+)\}/)![1]!
  const top = Number(handle.match(/\btop:\s*([\d.]+)px/)![1])
  const bottom = Number(handle.match(/\bbottom:\s*([\d.]+)px/)![1])
  assert.equal(top, bottom, 'unequal vertical insets shift the grip away from the panel midpoint')
  assert.match(css, /\.workspace-chat-resize-handle::after\s*\{[^}]*top:\s*50%[^}]*transform:\s*translate\(-50%,\s*-50%\)/)
})

test('the visible chat grip moves the panel without remounting it', async (t) => {
  const dom = createMarkdownDom()
  const { createRoot } = await import('react-dom/client')
  const loader = createSourceLoader({})
  const { WorkspaceChatDock } = loader.load(loader.source('features/workspace/WorkspaceChatDock.tsx'))
  const sides: string[] = []
  const container = document.createElement('div')
  container.className = 'session-workspace'
  container.getBoundingClientRect = () => ({ left: 0, top: 0, width: 1000, height: 800, right: 1000, bottom: 800, x: 0, y: 0, toJSON() {} })
  const chat = document.createElement('div')
  chat.className = 'session-workspace-chat'
  container.append(chat)
  document.body.append(container)
  const root = createRoot(chat)
  t.after(async () => {
    await act(async () => root.unmount())
    dom.close()
  })
  await act(async () => root.render(createElement(WorkspaceChatDock, { side: 'right', onSideChange: (side: string) => sides.push(side), onWidthChange: () => {} })))
  const handle = container.querySelector<HTMLButtonElement>('.workspace-chat-dock-handle')
  assert.ok(handle, '六个点抓手直接显示')

  const pointer = (type: string, x: number, y: number) => {
    const event = new window.Event(type, { bubbles: true })
    Object.defineProperties(event, { button: { value: 0 }, pointerId: { value: 1 }, clientX: { value: x }, clientY: { value: y } })
    return event
  }
  await act(async () => {
    handle.dispatchEvent(pointer('pointerdown', 800, 20))
    handle.dispatchEvent(pointer('pointermove', 120, 40))
    const chat = container.querySelector<HTMLElement>('.session-workspace-chat')
    assert.equal(container.classList.contains('is-docking'), true)
    assert.equal(container.style.getPropertyValue('--workspace-chat-dock-preview-x'), '120px')
    assert.equal(chat?.style.position, 'fixed')
    assert.equal(handle.style.position, '')
    handle.dispatchEvent(pointer('pointerup', 120, 40))
  })
  assert.deepEqual(sides, ['left'])
  assert.equal(container.classList.contains('is-docking'), false)
  assert.equal(document.querySelector('.workspace-chat-drag-shield'), null)
  assert.equal(container.querySelector<HTMLElement>('.session-workspace-chat')?.style.position, '')
  assert.ok(container.querySelector('.workspace-chat-dock-handle'), '拖动后保留六个点抓手')
})

test('pressing the chat grip keeps the layout until movement crosses the threshold, and cancellation restores it', async t => {
  const dom = createMarkdownDom()
  const { createRoot } = await import('react-dom/client')
  const loader = createSourceLoader({})
  const { WorkspaceChatDock } = loader.load(loader.source('features/workspace/WorkspaceChatDock.tsx'))
  const sides: string[] = []
  const container = document.body.appendChild(document.createElement('div'))
  container.className = 'session-workspace'
  container.getBoundingClientRect = () => new window.DOMRect(0, 0, 1000, 800)
  const chat = container.appendChild(document.createElement('div'))
  chat.className = 'session-workspace-chat'
  chat.style.width = '420px'
  chat.getBoundingClientRect = () => new window.DOMRect(580, 0, 420, 800)
  const root = createRoot(chat)
  t.after(async () => { await act(async () => root.unmount()); dom.close() })
  await act(async () => root.render(createElement(WorkspaceChatDock, { side: 'right', width: 420, onSideChange: (side: string) => sides.push(side), onWidthChange() {} })))
  const handle = container.querySelector('.workspace-chat-dock-handle')!
  const pointer = async (type: string, x: number, y: number) => {
    const event = new window.Event(type, { bubbles: true })
    Object.defineProperties(event, { button: { value: 0 }, pointerId: { value: 1 }, clientX: { value: x }, clientY: { value: y } })
    await act(async () => { handle.dispatchEvent(event) })
  }
  const initial = chat.getAttribute('style')
  await pointer('pointerdown', 600, 20)
  await pointer('pointermove', 602, 22)
  assert.equal(chat.getAttribute('style'), initial, '按住或轻微抖动不改变对话的定位及尺寸')
  assert.equal(document.querySelector('.workspace-chat-drag-shield'), null)
  assert.equal(container.classList.contains('is-docking'), false)
  await pointer('pointerup', 602, 22)
  assert.deepEqual(sides, [])
  assert.equal(chat.getAttribute('style'), initial, '单击结束也不改布局')
  for (const cancel of ['Escape', 'pointercancel', 'blur']) {
    await pointer('pointerdown', 600, 20)
    await pointer('pointermove', 100, 30)
    assert.equal(chat.style.position, 'fixed')
    assert.ok(document.querySelector('.workspace-chat-drag-shield'))
    if (cancel === 'pointercancel') await pointer(cancel, 100, 30)
    else await act(async () => { window.dispatchEvent(cancel === 'Escape' ? new window.KeyboardEvent('keydown', { key: 'Escape', bubbles: true }) : new window.Event('blur')) })
    await pointer('pointerup', 100, 30)
    assert.equal(chat.getAttribute('style'), initial)
    assert.equal(document.querySelector('.workspace-chat-drag-shield'), null)
    assert.deepEqual(sides, [], '取消或失焦不提交预览方向')
  }
})

test('dragging the panel edge resizes and commits the chat width', async (t) => {
  const dom = createMarkdownDom()
  const { createRoot } = await import('react-dom/client')
  const loader = createSourceLoader({})
  const { WorkspaceChatDock } = loader.load(loader.source('features/workspace/WorkspaceChatDock.tsx'))
  const widths: number[] = []
  const container = document.createElement('div')
  container.className = 'session-workspace'
  container.getBoundingClientRect = () => ({ left: 0, top: 0, width: 1200, height: 800, right: 1200, bottom: 800, x: 0, y: 0, toJSON() {} })
  const chat = document.createElement('div')
  chat.className = 'session-workspace-chat'
  chat.getBoundingClientRect = () => ({ left: 700, top: 0, width: 500, height: 800, right: 1200, bottom: 800, x: 700, y: 0, toJSON() {} })
  container.append(chat)
  document.body.append(container)
  const root = createRoot(chat)
  t.after(async () => {
    await act(async () => root.unmount())
    dom.close()
  })
  await act(async () => root.render(createElement(WorkspaceChatDock, { side: 'right', width: 500, onSideChange: () => {}, onWidthChange: (width: number) => widths.push(width) })))
  const handle = container.querySelector<HTMLElement>('.workspace-chat-resize-handle')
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
  assert.equal(document.querySelector('.workspace-chat-resize-shield'), null)
})

test('dragging the grip toward the top or bottom docks a full-width band', async (t) => {
  const dom = createMarkdownDom()
  const { createRoot } = await import('react-dom/client')
  const loader = createSourceLoader({})
  const { WorkspaceChatDock } = loader.load(loader.source('features/workspace/WorkspaceChatDock.tsx'))
  const sides: string[] = []
  const container = document.createElement('div')
  container.className = 'session-workspace'
  container.getBoundingClientRect = () => ({ left: 0, top: 0, width: 1000, height: 800, right: 1000, bottom: 800, x: 0, y: 0, toJSON() {} })
  const chat = document.createElement('div')
  chat.className = 'session-workspace-chat'
  chat.getBoundingClientRect = () => ({ left: 580, top: 8, width: 400, height: 760, right: 980, bottom: 768, x: 580, y: 8, toJSON() {} })
  container.append(chat)
  document.body.append(container)
  const root = createRoot(chat)
  t.after(async () => {
    await act(async () => root.unmount())
    dom.close()
  })
  await act(async () => root.render(createElement(WorkspaceChatDock, { side: 'right', width: 400, height: 360, onSideChange: (side: string) => sides.push(side), onWidthChange: () => {} })))
  const handle = container.querySelector<HTMLButtonElement>('.workspace-chat-dock-handle')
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
    assert.equal(container.style.getPropertyValue('--workspace-chat-dock-preview-band'), '360px')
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
  const { WorkspaceChatDock } = loader.load(loader.source('features/workspace/WorkspaceChatDock.tsx'))
  const heights: number[] = []
  const container = document.createElement('div')
  container.className = 'session-workspace'
  container.getBoundingClientRect = () => ({ left: 0, top: 0, width: 1000, height: 800, right: 1000, bottom: 800, x: 0, y: 0, toJSON() {} })
  const chat = document.createElement('div')
  chat.className = 'session-workspace-chat'
  chat.getBoundingClientRect = () => ({ left: 0, top: 0, width: 1000, height: 360, right: 1000, bottom: 360, x: 0, y: 0, toJSON() {} })
  container.append(chat)
  document.body.append(container)
  const root = createRoot(chat)
  t.after(async () => {
    await act(async () => root.unmount())
    dom.close()
  })
  await act(async () => root.render(createElement(WorkspaceChatDock, { side: 'top', width: 400, height: 360, onSideChange: () => {}, onWidthChange: () => {}, onHeightChange: (height: number) => heights.push(height) })))
  const handle = container.querySelector<HTMLElement>('.workspace-chat-resize-handle')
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
  assert.equal(document.querySelector('.workspace-chat-resize-shield'), null)
})


for (const [side, axis, shrink] of [['left', 'x', 'ArrowLeft'], ['right', 'x', 'ArrowRight'], ['top', 'y', 'ArrowUp'], ['bottom', 'y', 'ArrowDown']]) {
  test(`${side} resize starts from the displayed size after a viewport shrink and reserves workspace padding`, async t => {
    const dom = createMarkdownDom()
    const { createRoot } = await import('react-dom/client')
    const loader = createSourceLoader({})
    const { WorkspaceChatDock } = loader.load(loader.source('features/workspace/WorkspaceChatDock.tsx'))
    const saved: number[] = []
    const container = document.body.appendChild(document.createElement('div'))
    container.className = `session-workspace is-chat-${side}`
    container.style.padding = '12px 8px 8px'
    container.getBoundingClientRect = () => new window.DOMRect(0, 0, 1124, 864)
    const chat = container.appendChild(document.createElement('div'))
    chat.className = 'session-workspace-chat'
    chat.getBoundingClientRect = () => new window.DOMRect(0, 0, parseFloat(chat.style.width) || 549, parseFloat(chat.style.height) || 300)
    const root = createRoot(chat)
    t.after(async () => { await act(async () => root.unmount()); dom.close() })
    await act(async () => root.render(createElement(WorkspaceChatDock, { side, width: 796, height: 720, onSideChange() {}, onWidthChange: (size: number) => saved.push(size), onHeightChange: (size: number) => saved.push(size) })))
    const handle = chat.querySelector<HTMLElement>('.workspace-chat-resize-handle')!
    await act(async () => handle.dispatchEvent(new window.KeyboardEvent('keydown', { key: shrink, bubbles: true })))
    assert.equal(saved.at(-1), axis === 'x' ? 525 : 276, '按键以当前可见尺寸起算，不从旧偏好值逐步减')
    const grow = shrink === 'ArrowLeft' ? 'ArrowRight' : shrink === 'ArrowRight' ? 'ArrowLeft' : shrink === 'ArrowUp' ? 'ArrowDown' : 'ArrowUp'
    for (let i = 0; i < 40; i++) await act(async () => handle.dispatchEvent(new window.KeyboardEvent('keydown', { key: grow, bubbles: true })))
    assert.equal(saved.at(-1), axis === 'x' ? 780 : 596, '上限扣除内边距、8px 间隙和工具最小尺寸')
    await act(async () => handle.dispatchEvent(new window.KeyboardEvent('keydown', { key: shrink, bubbles: true })))
    assert.equal(saved.at(-1), axis === 'x' ? 756 : 572, '到达上限后一次反向按键立即生效')
  })
}

test('closing the chat keeps the draft and the reopen control brings it back', async t => {
  const dom = createMarkdownDom()
  const { createRoot } = await import('react-dom/client')
  const memory = new Map<string, string>()
  const previous = Object.getOwnPropertyDescriptor(globalThis, 'localStorage')
  Object.defineProperty(globalThis, 'localStorage', {
    configurable: true,
    value: { getItem: (key: string) => memory.get(key) ?? null, setItem: (key: string, value: string) => memory.set(key, value) },
  })
  const prefs = { hydrated: true, workspaceChatSide: 'left', workspaceChatWidth: 420, update(patch: Record<string, unknown>) { Object.assign(prefs, patch) } }
  const loader = createSourceLoader({
    'react-i18next': { useTranslation: () => ({ t: (key: string) => key }) },
    '@hugeicons/react': { HugeiconsIcon: () => createElement('svg') },
    '@hugeicons/core-free-icons': { BubbleChatIcon: {} },
    '@/shared/prefs/store': { usePrefs: Object.assign((select: (state: typeof prefs) => unknown) => select(prefs), { getState: () => prefs }) },
  })
  const { SessionWorkspace, WorkspaceChatClose } = loader.load(loader.source('features/workspace/SessionWorkspace.tsx'))
  const container = document.body.appendChild(document.createElement('div'))
  const root = createRoot(container)
  t.after(async () => {
    await act(async () => root.unmount())
    if (previous) Object.defineProperty(globalThis, 'localStorage', previous)
    else Reflect.deleteProperty(globalThis, 'localStorage')
    dom.close()
  })
  const scope = { accountId: 'account', sessionId: 'chat' }
  const render = (visible: boolean) => act(async () => {
    root.render(createElement(SessionWorkspace, { scope, visible },
      createElement(WorkspaceChatClose),
      createElement('textarea', { defaultValue: '先别发出去' }),
    ))
  })
  await render(true)
  const close = container.querySelector<HTMLButtonElement>('.workspace-chat-close')
  assert.equal(close?.getAttribute('aria-label'), '关闭对话')
  const draft = container.querySelector('textarea')!
  await act(async () => close!.click())
  assert.equal(container.querySelector('.workspace-chat-close'), null, '关掉后不再显示关闭按钮')
  assert.equal(container.querySelector('.session-workspace-chat')?.hasAttribute('hidden'), true)
  assert.equal(container.querySelector('textarea'), draft, '关闭不拆掉对话草稿')
  assert.match(memory.get('monkeyai.session-ui.account:chat') ?? '', /"workspaceChatHidden":true/)
  await render(false)
  assert.ok(!draft.closest('[hidden]'), '关闭最后一个工具立即恢复对话')
  assert.equal(container.querySelector('textarea'), draft, '自动恢复时保留输入框和草稿')
  await act(async () => root.render(null))
  await render(false)
  assert.ok(!container.querySelector('textarea')!.closest('[hidden]'), '重开无工具的旧布局时输入框可见')
  await render(true)
  assert.ok(container.querySelector('.session-workspace-chat[hidden]'), '工具恢复后仍遵循该会话的关闭偏好')
  const reopen = container.querySelector<HTMLButtonElement>('.window-chat-restore')
  assert.ok(reopen, '工具面板左上角留下重新打开的入口')
  await act(async () => reopen.click())
  assert.equal(container.querySelector('.session-workspace-chat')?.hasAttribute('hidden'), false)
  assert.ok(container.querySelector('.workspace-chat-close'))
  assert.match(memory.get('monkeyai.session-ui.account:chat') ?? '', /"workspaceChatHidden":false/)
})

test('the close control stays away when no tool panel can host the way back', async t => {
  const dom = createMarkdownDom()
  const { createRoot } = await import('react-dom/client')
  const prefs = { hydrated: true, workspaceChatSide: 'right', update() {} }
  const loader = createSourceLoader({
    'react-i18next': { useTranslation: () => ({ t: (key: string) => key }) },
    '@hugeicons/react': { HugeiconsIcon: () => null },
    '@hugeicons/core-free-icons': { BubbleChatIcon: {} },
    '@/shared/prefs/store': { usePrefs: Object.assign((select: (state: typeof prefs) => unknown) => select(prefs), { getState: () => prefs }) },
  })
  const { SessionWorkspace, WorkspaceChatClose } = loader.load(loader.source('features/workspace/SessionWorkspace.tsx'))
  const container = document.body.appendChild(document.createElement('div'))
  const root = createRoot(container)
  t.after(async () => { await act(async () => root.unmount()); dom.close() })
  await act(async () => root.render(createElement(SessionWorkspace, { scope: { accountId: 'account', sessionId: 'alone' }, visible: false }, createElement(WorkspaceChatClose), createElement('textarea'))))
  assert.equal(container.querySelector('.workspace-chat-close'), null, '没有打开的工具时不提供关闭，避免关完回不来')
})
