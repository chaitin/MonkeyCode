/**
 * [INPUT]: 依赖React 与隔离 DOM。
 * [OUTPUT]: 提供布局、可见性和异步渲染测试环境；画布上下文返回空，避免 jsdom 打印未实现错误。
 * [POS]: Web 测试的 DOM 边界，结束时恢复全局对象。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
import { createRequire } from 'node:module'
import { act } from 'react'

// Exercise real React DOM commits while controlling only layout and visibility.
// JSDOM does not calculate layout or implement IntersectionObserver.
export function createMarkdownDom() {
  const { JSDOM } = createRequire(import.meta.url)('jsdom')
  const dom = new JSDOM('<!doctype html><html><body></body></html>', { url: 'http://localhost/' })
  const previous = new Map<string, PropertyDescriptor | undefined>()
  const install = (name: string, value: unknown) => {
    previous.set(name, Object.getOwnPropertyDescriptor(globalThis, name))
    Object.defineProperty(globalThis, name, { configurable: true, writable: true, value })
  }
  for (const name of ['window', 'document', 'navigator', 'Node', 'Element', 'HTMLElement', 'HTMLInputElement', 'HTMLButtonElement', 'SVGElement', 'Document', 'ShadowRoot', 'NodeList', 'NodeFilter', 'MutationObserver']) install(name, dom.window[name])
  install('IS_REACT_ACT_ENVIRONMENT', true)
  install('getComputedStyle', dom.window.getComputedStyle.bind(dom.window))
  Object.defineProperty(dom.window.HTMLElement.prototype, 'offsetHeight', { get: () => 32 })
  // jsdom 不实现媒体加载：读元数据的组件收尾时会调 load() 释放资源，不补空实现就会刷 “Not implemented” 报错
  dom.window.HTMLMediaElement.prototype.load = () => {}
  Object.defineProperty(dom.window.HTMLElement.prototype, 'offsetWidth', { get: () => 720 })
  dom.window.matchMedia = () => ({ matches: false, addListener() {}, removeListener() {}, addEventListener() {}, removeEventListener() {} })
  // jsdom 没有 2D 画布，调用会先打印再抛错。生成点阵在拿不到上下文时自己停，测试里直接返回空。
  dom.window.HTMLCanvasElement.prototype.getContext = () => null

  let id = 0
  const idle = new Map<number, (deadline: unknown) => void>()
  const frames = new Map<number, (time: number) => void>()
  dom.window.requestIdleCallback = (callback: (deadline: unknown) => void) => { idle.set(++id, callback); return id }
  dom.window.cancelIdleCallback = (key: number) => idle.delete(key)
  dom.window.requestAnimationFrame = (callback: (time: number) => void) => { frames.set(++id, callback); return id }
  dom.window.cancelAnimationFrame = (key: number) => frames.delete(key)
  install('requestAnimationFrame', dom.window.requestAnimationFrame)
  install('cancelAnimationFrame', dom.window.cancelAnimationFrame)

  const observers = new Set<VisibilityObserver>()
  class VisibilityObserver {
    targets = new Set<Element>()
    callback: (entries: unknown[], observer: VisibilityObserver) => void
    constructor(callback: VisibilityObserver['callback']) { this.callback = callback }
    observe(target: Element) { this.targets.add(target); observers.add(this) }
    unobserve(target: Element) { this.targets.delete(target) }
    disconnect() { this.targets.clear(); observers.delete(this) }
    takeRecords() { return [] }
  }
  class ResizeObserverStub { observe() {} unobserve() {} disconnect() {} }
  dom.window.ResizeObserver = ResizeObserverStub
  install('ResizeObserver', ResizeObserverStub)
  dom.window.IntersectionObserver = VisibilityObserver
  install('IntersectionObserver', VisibilityObserver)

  async function settle() {
    await act(async () => {
      await Promise.resolve()
      for (let n = 0; frames.size && n < 20; n++) {
        const callbacks = [...frames.values()]
        frames.clear()
        callbacks.forEach(callback => callback(performance.now()))
        await Promise.resolve()
      }
      if (frames.size) throw new Error('Animation frames did not settle')
    })
  }

  return {
    settle,
    pending: () => [...observers].reduce((count, observer) => count + observer.targets.size, 0),
    async reveal(predicate: (element: Element) => boolean = () => true) {
      let count = 0
      await act(async () => {
        for (const observer of [...observers]) {
          const entries = [...observer.targets].filter(predicate).map(target => ({ target, isIntersecting: true, intersectionRatio: 1 }))
          count += entries.length
          if (entries.length) observer.callback(entries, observer)
        }
        await Promise.resolve()
      })
      await settle()
      return count
    },
    async runIdle() {
      // Real idle turns yield to React before the next batch checks its progress.
      for (let n = 0; idle.size && n < 100; n++) {
        await act(async () => {
          const callbacks = [...idle.values()]
          idle.clear()
          callbacks.forEach(callback => callback({ didTimeout: true, timeRemaining: () => 0 }))
          await Promise.resolve()
        })
        await settle()
      }
      if (idle.size) throw new Error('Idle callbacks did not settle')
    },
    async conceal(predicate: (element: Element) => boolean = () => true) {
      await act(async () => {
        for (const observer of [...observers]) {
          const entries = [...observer.targets].filter(predicate).map(target => ({ target, isIntersecting: false, intersectionRatio: 0 }))
          if (entries.length) observer.callback(entries, observer)
        }
      })
      await settle()
    },
    clear() { observers.clear(); idle.clear(); frames.clear() },
    close() {
      dom.window.close()
      for (const [name, descriptor] of previous) {
        if (descriptor) Object.defineProperty(globalThis, name, descriptor)
        else Reflect.deleteProperty(globalThis, name)
      }
    },
  }
}
