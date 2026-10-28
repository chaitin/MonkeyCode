/**
 * [INPUT]: 依赖真实 React、Base UI Dialog 与共享通知组件，替换 Sonner 渲染为位置探针。
 * [OUTPUT]: 验证关闭弹窗不登记、嵌套关闭不提前恢复位置、严格模式重挂载和底部位置保持。
 * [POS]: 全局通知与弹层生命周期的回归；真实几何另由浏览器验收。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
import { after, test } from 'node:test'
import assert from 'node:assert/strict'
import { createRequire } from 'node:module'
import { fileURLToPath } from 'node:url'
import * as React from 'react'
import { createSourceLoader } from './helpers/load-source.ts'

const require = createRequire(import.meta.url)
const { JSDOM } = require('jsdom')
const dom = new JSDOM('<!doctype html><html><body></body></html>', { url: 'http://localhost/', pretendToBeVisual: true })
dom.window.PointerEvent ??= dom.window.MouseEvent
dom.window.matchMedia = () => ({ matches: false, addListener() {}, removeListener() {}, addEventListener() {}, removeEventListener() {} })
const previous = new Map<string, PropertyDescriptor | undefined>()
for (const name of ['window', 'document', 'navigator', 'Node', 'Element', 'HTMLElement', 'HTMLInputElement', 'PointerEvent', 'NodeFilter', 'MutationObserver', 'getComputedStyle', 'requestAnimationFrame', 'cancelAnimationFrame', 'IS_REACT_ACT_ENVIRONMENT']) {
  previous.set(name, Object.getOwnPropertyDescriptor(globalThis, name))
  const value = name === 'IS_REACT_ACT_ENVIRONMENT' ? true : dom.window[name]
  Object.defineProperty(globalThis, name, { configurable: true, value: typeof value === 'function' && /^[a-z]/.test(name) ? value.bind(dom.window) : value })
}
after(() => {
  dom.window.close()
  for (const [name, descriptor] of previous) {
    if (descriptor) Object.defineProperty(globalThis, name, descriptor)
    else Reflect.deleteProperty(globalThis, name)
  }
})
const { createRoot } = await import('react-dom/client')
const loader = createSourceLoader({
  '@hugeicons/core-free-icons': await import('@hugeicons/core-free-icons'),
  '@hugeicons/react': await import('@hugeicons/react'),
  sonner: { Toaster: ({ position }: { position: string }) => React.createElement('output', { 'data-toast-position': position }) },
})
const components = new URL('../../../packages/ui/src/components/', import.meta.url)
const { Dialog, DialogContent, DialogTitle } = loader.load(fileURLToPath(new URL('dialog.tsx', components)))
const { Toaster } = loader.load(fileURLToPath(new URL('sonner.tsx', components)))

test('toast placement follows mounted dialogs through nesting, strict mode and cleanup', async t => {
  const container = document.createElement('div')
  document.body.append(container)
  let root = createRoot(container)
  t.after(async () => { await React.act(async () => root.unmount()); container.remove() })
  const render = async (outer: boolean, inner: boolean, position = 'top-center') => {
    await React.act(async () => root.render(React.createElement(React.StrictMode, null,
      React.createElement(Dialog, { open: outer },
        React.createElement(DialogContent, { 'aria-describedby': undefined },
          React.createElement(DialogTitle, null, '设置'),
          React.createElement(Dialog, { open: inner },
            React.createElement(DialogContent, { 'aria-describedby': undefined }, React.createElement(DialogTitle, null, '连接器'))))),
      React.createElement(Toaster, { position }))))
  }
  const expectPosition = async (position: string) => {
    const until = Date.now() + 2000
    while (container.querySelector('output')?.getAttribute('data-toast-position') !== position && Date.now() < until) {
      await React.act(async () => { await new Promise(resolve => setTimeout(resolve, 10)) })
    }
    assert.equal(container.querySelector('output')?.getAttribute('data-toast-position'), position)
  }
  await render(false, true)
  await expectPosition('top-center')
  for (let i = 0; i < 3; i++) {
    await render(true, false)
    await expectPosition('bottom-center')
    await render(true, true)
    await expectPosition('bottom-center')
    await render(true, false)
    await expectPosition('bottom-center')
    await render(false, false)
    await expectPosition('top-center')
  }
  await render(true, true, 'top-left')
  await expectPosition('bottom-left')
  await render(true, false, 'top-right')
  await expectPosition('bottom-right')
  await render(true, false, 'bottom-left')
  await expectPosition('bottom-left')
  await React.act(async () => root.unmount())
  root = createRoot(container)
  await render(false, false)
  await expectPosition('top-center')
})
