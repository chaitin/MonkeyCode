/**
 * [INPUT]: 依赖真实 SidebarTitle、React DOM 和受控布局、计时器及浏览器动画边界。
 * [OUTPUT]: 验证按距离计时与首尾缓动、短标题不动、离开取消、菜单和键盘入口、调宽重算及减少动态效果。
 * [POS]: 侧栏行内标题交互回归，不依赖真实账号。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import * as React from 'react'
import { createMarkdownDom } from './helpers/markdown-dom.ts'
import { createSourceLoader } from './helpers/load-source.ts'

test('侧栏长标题按阅读速度平滑起停，并随菜单、尺寸和动态效果偏好正确清理', async t => {
  const dom = createMarkdownDom()
  const { createRoot } = await import('react-dom/client')
  const timers = new Map<number, { callback: () => void; delay: number }>()
  let timerId = 0
  window.setTimeout = ((callback: () => void, delay: number) => {
    timers.set(++timerId, { callback, delay })
    return timerId
  }) as typeof window.setTimeout
  window.clearTimeout = (id: unknown) => { if (typeof id === 'number') timers.delete(id) }
  const tick = () => {
    const pending = [...timers.values()]
    timers.clear()
    pending.forEach(timer => { assert.equal(timer.delay, 300); timer.callback() })
  }
  let reduced = false
  const mediaListeners = new Set<() => void>()
  window.matchMedia = (() => ({
    get matches() { return reduced },
    addEventListener(_event: string, callback: () => void) { mediaListeners.add(callback) },
    removeEventListener(_event: string, callback: () => void) { mediaListeners.delete(callback) },
  })) as unknown as typeof window.matchMedia
  const observers = new Set<ResizeStub>()
  class ResizeStub {
    readonly callback: () => void
    constructor(callback: () => void) { this.callback = callback }
    observe() { observers.add(this) }
    disconnect() { observers.delete(this) }
  }
  globalThis.ResizeObserver = ResizeStub as unknown as typeof ResizeObserver
  let textWidth = 286
  let frameWidth = 200
  window.HTMLElement.prototype.getBoundingClientRect = function () {
    return { width: this.classList.contains('sidebar-title-text') ? textWidth : frameWidth } as DOMRect
  }
  const animations: { frames: Keyframe[]; options: KeyframeAnimationOptions; cancelled: boolean }[] = []
  window.HTMLElement.prototype.animate = function (frames, options) {
    const entry = { frames: frames as Keyframe[], options: options as KeyframeAnimationOptions, cancelled: false }
    animations.push(entry)
    return { cancel() { entry.cancelled = true } } as Animation
  }
  const loader = createSourceLoader({
    '@monkeyai/ui/lib/utils': { cn: (...parts: unknown[]) => parts.filter(Boolean).join(' ') },
  })
  const { SidebarTitle } = loader.load(loader.source('app/shell/SidebarTitle.tsx'))
  const container = document.body.appendChild(document.createElement('div'))
  const root = createRoot(container)
  t.after(async () => { await React.act(async () => root.unmount()); dom.close() })
  await React.act(async () => root.render(React.createElement('div', null,
    React.createElement('button', { 'data-sidebar': 'menu-button' }, React.createElement(SidebarTitle, null, '需要滚动查看末尾的长标题')),
    React.createElement('button', { 'data-sidebar': 'menu-action' }, '菜单'),
  )))
  const button = container.querySelector<HTMLElement>('[data-sidebar="menu-button"]')!
  const action = container.querySelector<HTMLElement>('[data-sidebar="menu-action"]')!
  container.querySelector<HTMLElement>('.sidebar-title')!.style.setProperty('--sidebar-title-fade', '34px')
  for (const control of [button, action]) {
    const matches = control.matches.bind(control)
    Object.defineProperty(control, 'matches', { value: (selector: string) => selector.startsWith(':hover, :focus-visible')
      ? control.dataset.hovered === 'true' || control.dataset.focused === 'true' || (selector.includes('[aria-expanded') && control.getAttribute('aria-expanded') === 'true')
      : matches(selector) })
  }
  const hover = (control: HTMLElement, on: boolean) => {
    control.dataset.hovered = String(on)
    control.dispatchEvent(new window.MouseEvent(on ? 'mouseenter' : 'mouseleave'))
  }

  hover(button, true)
  assert.equal(animations.length, 0, '短暂停留不立即滚动')
  hover(button, false)
  tick()
  assert.equal(animations.length, 0, '在等待期间离开不会迟到启动')

  hover(button, true)
  tick()
  assert.equal(animations.length, 1)
  const first = animations[0]!
  assert.equal(first.frames.at(-1)?.transform, 'translateX(-120px)', '末尾停在菜单前的渐隐区')
  assert.equal(first.options.duration, 3200, '120px 不再固定用 1.6 秒走完')
  assert.notEqual(first.frames[0]?.easing, 'linear', '起步加速')
  assert.notEqual(first.frames[2]?.easing, 'linear', '末尾减速')
  const x = (frame: Keyframe) => Number(String(frame.transform).match(/translateX\(([-.\d]+)px\)/)?.[1])
  const middleSpeed = (x(first.frames[1]!) - x(first.frames[2]!))
    / ((Number(first.frames[2]?.offset) - Number(first.frames[1]?.offset)) * Number(first.options.duration) / 1000)
  assert.ok(Math.abs(middleSpeed - 40) < 0.001, '中段保持每秒 40px')
  textWidth += 80
  for (const observer of [...observers]) observer.callback()
  assert.equal(first.cancelled, true, '尺寸变化取消旧终点')
  assert.equal(animations.at(-1)?.options.duration, 5200, '多出 80px 只增加两秒')
  const count = animations.length
  for (const observer of [...observers]) observer.callback()
  assert.equal(animations.length, count, '相同尺寸通知不重启动画')
  hover(button, false)
  assert.equal(animations.at(-1)?.cancelled, true)
  assert.equal(observers.size, 0, '离开后不保留尺寸监听')

  textWidth = 100
  hover(button, true)
  tick()
  assert.equal(animations.length, count, '能放下的短标题不移动')
  hover(button, false)

  textWidth = 286
  await React.act(async () => { button.setAttribute('aria-expanded', 'true') })
  tick()
  assert.equal(animations.length, count, '展开项目或文件夹不算悬停，不自动滚动')
  await React.act(async () => { button.removeAttribute('aria-expanded') })
  await React.act(async () => { action.setAttribute('aria-expanded', 'true') })
  tick()
  assert.equal(animations.length, count + 1, '打开菜单后仍可读到标题末尾')
  await React.act(async () => { action.setAttribute('aria-expanded', 'false') })
  assert.equal(animations.at(-1)?.cancelled, true)

  button.dataset.focused = 'true'
  button.dispatchEvent(new window.FocusEvent('focusin', { bubbles: true }))
  tick()
  assert.equal(animations.length, count + 2, '键盘聚焦沿用相同滚动')
  reduced = true
  mediaListeners.forEach(listener => listener())
  assert.equal(animations.at(-1)?.cancelled, true, '减少动态效果立即停止已有动画')
  const reducedCount = animations.length
  hover(button, true)
  tick()
  assert.equal(animations.length, reducedCount)
  button.dataset.focused = 'false'
  hover(button, false)
  reduced = false
  mediaListeners.forEach(listener => listener())
  hover(button, true)
  await React.act(async () => root.unmount())
  tick()
  assert.equal(animations.length, reducedCount, '卸载清除尚未启动的计时器')
  assert.equal(mediaListeners.size, 0)
})
