/**
 * [INPUT]: 真实 beUI 调色盘、共享选色入口与隔离 DOM。
 * [OUTPUT]: 验证 alpha 精度、草稿、格式切换、拖动事务、禁用与迟到取色隔离。
 * [POS]: 选色器行为回归；完整布局和动效另由浏览器验收。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
import test from 'node:test'
import assert from 'node:assert/strict'
import { createRequire } from 'node:module'
import { fileURLToPath } from 'node:url'
import * as React from 'react'
import { createMarkdownDom } from './helpers/markdown-dom.ts'
import { createSourceLoader, fakeTranslation } from './helpers/load-source.ts'
import { openColorField } from './helpers/color-field.ts'

const loader = createSourceLoader({ 'react-i18next': fakeTranslation() })
const picker = () => loader.load(fileURLToPath(new URL('../../../packages/ui/src/components/color-picker.tsx', import.meta.url)))

async function fixture(t: any, initial = '#123456', alpha = true, eyeDropper?: any) {
  const dom = createMarkdownDom()
  window.matchMedia = () => ({ matches: true, addListener() {}, removeListener() {}, addEventListener() {}, removeEventListener() {} }) as any
  if (eyeDropper) (window as any).EyeDropper = eyeDropper
  const { createRoot } = createRequire(import.meta.url)('react-dom/client')
  const { ColorField } = loader.load(loader.source('shared/ui/ColorField.tsx'))
  const host = document.createElement('div'); document.body.append(host)
  const root = createRoot(host), events: string[] = []
  let current = initial
  function Host({ disabled = false }: { disabled?: boolean }) {
    const [value, setValue] = React.useState(initial)
    return React.createElement(ColorField, { label: '测试颜色', value, alpha, disabled,
      onBeginChange() { events.push('begin') },
      onChange(next: string) { current = next; setValue(next); events.push(`change:${next}`) },
      onCommit(next: string) { events.push(`commit:${next}`) },
      onEndChange() { events.push('end') },
    })
  }
  const render = async (disabled = false) => React.act(async () => root.render(React.createElement(Host, { disabled })))
  t.after(async () => { await React.act(async () => root.unmount()); host.remove(); dom.close() })
  await render()
  const hex = await openColorField(host, '测试颜色')
  const panel = hex.closest('.color-field-panel')!
  const type = async (input: HTMLInputElement, value: string) => React.act(async () => {
    input.focus()
    Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, 'value')!.set!.call(input, value)
    input.dispatchEvent(new window.Event('input', { bubbles: true }))
  })
  return { host, root, hex, panel, events, render, type, current: () => current }
}

test('all 256 alpha bytes round-trip exactly; neutral colors keep their hue and saturation', t => {
  const dom = createMarkdownDom()
  t.after(() => dom.close())
  window.matchMedia = () => ({ matches: true, addListener() {}, removeListener() {}, addEventListener() {}, removeEventListener() {} }) as any
  const { parseHex, formatHex, rgbaToHsva, hsvaToRgba } = picker()
  for (let byte = 0; byte < 256; byte++) {
    const hex = `#123456${byte.toString(16).padStart(2, '0')}`
    assert.equal(formatHex(hsvaToRgba(rgbaToHsva(parseHex(hex)))), byte === 255 ? '#123456' : hex)
  }
  assert.equal(formatHex(parseHex('#abc8')), '#aabbcc88')
  assert.equal(parseHex('not a color'), null)
  assert.equal(rgbaToHsva({ r: 40, g: 40, b: 40, a: 1 }, { h: 240, s: 50, v: 100, a: 1 }).h, 240)
  assert.equal(rgbaToHsva({ r: 0, g: 0, b: 0, a: 1 }, { h: 240, s: 50, v: 100, a: 1 }).s, 50)
})

test('valid drafts preview live, blur commits once, and invalid drafts never overwrite a color', async t => {
  const f = await fixture(t)
  await f.type(f.hex, 'abc')
  assert.deepEqual(f.events, [])
  await React.act(async () => f.hex.blur())
  assert.deepEqual(f.events, ['begin', 'change:#aabbcc', 'commit:#aabbcc', 'end'])
  await f.type(f.hex, '123456'); await f.type(f.hex, '654321')
  assert.deepEqual(f.events.slice(4), ['begin', 'change:#123456', 'change:#654321'])
  await React.act(async () => f.hex.blur())
  assert.deepEqual(f.events.slice(-2), ['commit:#654321', 'end'])
  const count = f.events.length
  await f.type(f.hex, 'zzzzzz'); await React.act(async () => f.hex.blur())
  assert.equal(f.hex.value, '654321')
  assert.equal(f.events.length, count)
})

test('RGB/HSL switching and opacity editing preserve current channels and full alpha bytes', async t => {
  const f = await fixture(t, '#12345681')
  const format = f.panel.querySelector<HTMLButtonElement>('.color-picker-format')!
  await React.act(async () => format.click())
  await f.type(f.panel.querySelector('[aria-label="colorPicker.red"]')!, '100')
  await React.act(async () => (document.activeElement as HTMLElement).blur())
  assert.equal(f.current(), '#64345681')
  await React.act(async () => format.click())
  assert.ok(f.panel.querySelector('[aria-label="colorPicker.lightness"]'))
  await f.type(f.panel.querySelector('[aria-label="colorPicker.opacity"]:is(input)')!, '0')
  await React.act(async () => (document.activeElement as HTMLElement).blur())
  assert.equal(f.current(), '#64345600')
  await React.act(async () => format.click())
  assert.equal(f.panel.querySelector<HTMLInputElement>('[aria-label="colorPicker.hex"]')!.value, '64345600')
})

test('one drag produces one undo transaction even when releasing capture synchronously dispatches lostcapture', async t => {
  const f = await fixture(t, '#ff0000')
  const area = f.panel.querySelector<HTMLElement>('[aria-label="colorPicker.area"]')!.closest<HTMLElement>('.touch-none')!
  area.getBoundingClientRect = () => ({ left: 0, top: 0, width: 100, height: 100 }) as DOMRect
  area.setPointerCapture = () => {}
  area.hasPointerCapture = () => true
  const pointer = (type: string, x: number, y: number) => {
    const event = new window.MouseEvent(type, { bubbles: true, clientX: x, clientY: y, button: 0 })
    Object.defineProperty(event, 'pointerId', { value: 1 }); area.dispatchEvent(event)
  }
  area.releasePointerCapture = () => pointer('lostpointercapture', 70, 30)
  await React.act(async () => pointer('pointerdown', 20, 20))
  await React.act(async () => pointer('pointermove', 40, 30))
  await React.act(async () => pointer('pointermove', 70, 30))
  assert.equal(f.events.filter(item => item === 'begin').length, 1)
  assert.equal(f.events.filter(item => item.startsWith('commit:')).length, 0)
  await React.act(async () => pointer('pointerup', 70, 30))
  assert.equal(f.events.filter(item => item.startsWith('commit:')).length, 1)
  assert.equal(f.events.filter(item => item === 'end').length, 1)
})

test('disabling an active edit commits once and removes the popup from interaction', async t => {
  const f = await fixture(t)
  await f.type(f.hex, 'abcdef')
  await f.render(true)
  assert.equal(f.events.filter(item => item === 'end').length, 1)
  assert.equal(f.host.querySelector<HTMLButtonElement>('[data-color-picker-trigger]')!.disabled, true)
  assert.equal(f.host.querySelector('[data-color-picker-trigger]')!.getAttribute('aria-expanded'), 'false')
  await f.render(false)
  const hex = await openColorField(f.host, '测试颜色')
  await f.type(hex, '654321'); await React.act(async () => hex.blur())
  assert.equal(f.events.filter(item => item === 'begin').length, 2, '重新启用后能开始新的撤销事务')
  assert.equal(f.events.filter(item => item === 'end').length, 2)
})

test('opaque-only fields reject alpha hex and do not expose transparency controls', async t => {
  const f = await fixture(t, '#123456', false)
  assert.equal(f.panel.querySelector('[role="slider"][aria-label="colorPicker.opacity"]'), null)
  for (const invalid of ['abcd', 'abcdef81']) {
    await f.type(f.hex, invalid); await React.act(async () => f.hex.blur())
    assert.equal(f.current(), '#123456')
    assert.equal(f.hex.value, '123456')
  }
  assert.deepEqual(f.events, [])
})

test('unmounting an unfinished live preview closes its transaction exactly once', async t => {
  const f = await fixture(t)
  await f.type(f.hex, 'abcdef')
  await React.act(async () => f.root.render(null))
  assert.deepEqual(f.events, ['begin', 'change:#abcdef', 'commit:#abcdef', 'end'])
})

test('screen sampling is aborted on popup close and a late result cannot change the color', async t => {
  let resolve!: (value: { sRGBHex: string }) => void
  let signal!: AbortSignal
  class EyeDropper { open(options: { signal: AbortSignal }) { signal = options.signal; return new Promise<{ sRGBHex: string }>(done => { resolve = done }) } }
  const f = await fixture(t, '#123456', true, EyeDropper)
  await React.act(async () => f.panel.querySelector<HTMLButtonElement>('[aria-label="colorPicker.eyeDropper"]')!.click())
  await React.act(async () => f.host.querySelector<HTMLButtonElement>('[data-color-picker-trigger]')!.click())
  assert.equal(signal.aborted, true)
  await React.act(async () => resolve({ sRGBHex: '#abcdef' }))
  assert.equal(f.current(), '#123456')
  assert.deepEqual(f.events, [])
})
