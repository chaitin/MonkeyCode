import { after, test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import * as React from 'react'

// 桌面端的右键菜单：条目从右键落点现算，动作由宿主的原生命令执行。
// 菜单组件用替身，重点是哪一处给哪些条目，以及点下去之后焦点、选区和宿主调用对不对得上。

const require = createRequire(import.meta.url)
const { JSDOM } = require('jsdom')
const ts = require('typescript')
const dom = new JSDOM('<!doctype html><html><body></body></html>', { url: 'http://localhost/', pretendToBeVisual: true })
const clipboard: string[] = []
Object.defineProperty(dom.window.navigator, 'clipboard', {
  configurable: true,
  value: { writeText: async (text: string) => { clipboard.push(text) } },
})
const previous = new Map<string, PropertyDescriptor | undefined>()
for (const [name, value] of Object.entries({
  window: dom.window, document: dom.window.document, navigator: dom.window.navigator,
  HTMLElement: dom.window.HTMLElement, HTMLInputElement: dom.window.HTMLInputElement,
  HTMLTextAreaElement: dom.window.HTMLTextAreaElement, HTMLAnchorElement: dom.window.HTMLAnchorElement,
  HTMLImageElement: dom.window.HTMLImageElement, Element: dom.window.Element, MouseEvent: dom.window.MouseEvent,
  IS_REACT_ACT_ENVIRONMENT: true,
})) {
  previous.set(name, Object.getOwnPropertyDescriptor(globalThis, name))
  Object.defineProperty(globalThis, name, { configurable: true, value })
}
const { createRoot } = await import('react-dom/client')
const { act } = await import('react')
after(() => {
  dom.window.close()
  for (const [name, descriptor] of previous) {
    if (descriptor) Object.defineProperty(globalThis, name, descriptor)
    else Reflect.deleteProperty(globalThis, name)
  }
})

const compile = (path: string) => ts.transpileModule(readFileSync(new URL(path, import.meta.url), 'utf8'), {
  compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022, jsx: ts.JsxEmit.ReactJSX },
}).outputText
const evaluate = (compiled: string, resolve: (name: string) => unknown) => {
  const module = { exports: {} as any }
  new Function('require', 'exports', 'module', compiled)(resolve, module.exports, module)
  return module.exports
}

// 只有类型导入，直接用真实实现
const editMenu = evaluate(compile('../src/shared/edit-menu/edit-menu.ts'), (name) => { throw new Error('unexpected import ' + name) })
const { describeEditTarget, editMenuGroups, editShortcut } = editMenu

const calls: string[] = []
const host = {
  kind: 'electron',
  platform: 'darwin',
  openExternal: async (url: string) => { calls.push('openExternal:' + url) },
  edit: {
    command: async (command: string) => { calls.push('command:' + command) },
    copyImage: async (x: number, y: number) => { calls.push(`copyImage:${x},${y}`) },
  },
}
let menu: { open: boolean; onOpenChange(open: boolean): void; onOpenChangeComplete(open: boolean): void } | null = null
const { EditContextMenu } = evaluate(compile('../src/shared/edit-menu/EditContextMenu.tsx'), (name: string) => {
  if (name === 'react') return React
  if (name === 'react/jsx-runtime') return require('react/jsx-runtime')
  if (name === 'react-i18next') return { useTranslation: () => ({ t: (key: string) => key }) }
  if (name === '@/services/host') return { host }
  if (name === './edit-menu') return editMenu
  if (name === '@/shared/ui/pointAnchor') return evaluate(compile('../src/shared/ui/pointAnchor.ts'), (name) => { throw new Error('unexpected import ' + name) })
  if (name === '@monkeyai/ui/components/dropdown-menu') return {
    DropdownMenu: ({ children, open, onOpenChange, onOpenChangeComplete }: any) => {
      menu = { open, onOpenChange, onOpenChangeComplete }
      return open ? children : null
    },
    DropdownMenuContent: ({ children }: any) => React.createElement('div', { role: 'menu' }, children),
    DropdownMenuItem: ({ children, disabled, onClick }: any) => React.createElement('button', { role: 'menuitem', disabled, onClick }, children),
    DropdownMenuSeparator: () => React.createElement('hr'),
    DropdownMenuShortcut: ({ children }: any) => React.createElement('kbd', null, children),
  }
  throw new Error('unexpected import ' + name)
})

const document = dom.window.document
function mount() {
  calls.length = 0
  clipboard.length = 0
  menu = null
  document.body.innerHTML = ''
  dom.window.getSelection()?.removeAllRanges()
  const container = document.createElement('div')
  document.body.append(container)
  const root = createRoot(container)
  act(() => root.render(React.createElement(EditContextMenu)))
  return {
    items: () => [...document.querySelectorAll('[role=menuitem]')] as HTMLButtonElement[],
    labels: () => [...document.querySelectorAll('[role=menuitem]')].map((item) => item.childNodes[0]?.textContent ?? ''),
    rightClick: (target: Element, point = { x: 120, y: 240 }) => {
      const event = new dom.window.MouseEvent('contextmenu', { bubbles: true, cancelable: true, clientX: point.x, clientY: point.y })
      act(() => { target.dispatchEvent(event) })
      return event
    },
    // base-ui 里点条目会关菜单，动作在关完之后才执行
    choose: (label: string) => {
      const item = [...document.querySelectorAll('[role=menuitem]')].find((node) => node.childNodes[0]?.textContent === label)
      assert.ok(item, label + ' 不在菜单里：' + JSON.stringify([...document.querySelectorAll('[role=menuitem]')].map((node) => node.textContent)))
      act(() => { (item as HTMLButtonElement).click() })
      act(() => { menu!.onOpenChange(false) })
      act(() => { menu!.onOpenChangeComplete(false) })
    },
    unmount: () => act(() => root.unmount()),
  }
}

const field = (value = 'hello draft') => {
  const textarea = document.createElement('textarea')
  textarea.value = value
  document.body.append(textarea)
  return textarea
}

test('an editable field gets the full edit menu with platform shortcuts', () => {
  const view = mount()
  const textarea = field()
  textarea.setSelectionRange(0, 5)
  view.rightClick(textarea)
  assert.deepEqual(view.labels(), ['edit.undo', 'edit.redo', 'edit.cut', 'edit.copy', 'edit.paste', 'edit.selectAll'])
  assert.deepEqual(view.items().map((item) => item.disabled), [false, false, false, false, false, false])
  assert.deepEqual([...document.querySelectorAll('kbd')].map((key) => key.textContent), ['⌘Z', '⇧⌘Z', '⌘X', '⌘C', '⌘V', '⌘A'])
  assert.equal(editShortcut('undo', 'win32'), 'Ctrl+Z')
  view.unmount()
})

test('cut and copy stay disabled without a selection, and an empty field cannot select all', () => {
  const view = mount()
  const textarea = field('')
  view.rightClick(textarea)
  assert.deepEqual(view.items().map((item) => [item.childNodes[0]?.textContent, item.disabled]), [
    ['edit.undo', false], ['edit.redo', false], ['edit.cut', true], ['edit.copy', true], ['edit.paste', false], ['edit.selectAll', true],
  ])
  view.unmount()
})

test('choosing an item hands focus and the selection back to the field the menu came from', () => {
  const view = mount()
  const textarea = field()
  textarea.setSelectionRange(2, 7)
  view.rightClick(textarea)
  // 菜单拿走焦点：动作执行前必须自己还回去
  textarea.blur()
  view.choose('edit.paste')
  assert.equal(document.activeElement, textarea)
  assert.deepEqual([textarea.selectionStart, textarea.selectionEnd], [2, 7])
  assert.deepEqual(calls, ['command:paste'])
  view.unmount()
})

test('read-only text offers copy for the selection the menu captured, not whatever is selected later', () => {
  const view = mount()
  const paragraph = document.createElement('p')
  paragraph.textContent = '一段回答'
  document.body.append(paragraph)
  const selection = dom.window.getSelection()
  const range = document.createRange()
  range.selectNodeContents(paragraph)
  selection.removeAllRanges()
  selection.addRange(range)
  view.rightClick(paragraph)
  assert.deepEqual(view.labels(), ['edit.copy'])
  // 选区在菜单关掉前就可能没了，复制不能再去读它
  selection.removeAllRanges()
  view.choose('edit.copy')
  assert.deepEqual(clipboard, ['一段回答'])
  assert.deepEqual(calls, [], '只读区域的复制不需要惊动宿主')
  view.unmount()
})

test('empty spots open no menu, and a right click the page already handled is left alone', () => {
  const view = mount()
  const paragraph = document.createElement('p')
  paragraph.textContent = '没有选中'
  document.body.append(paragraph)
  const bare = view.rightClick(paragraph)
  assert.deepEqual(view.labels(), [])
  assert.equal(bare.defaultPrevented, false, '不弹菜单时不要拦下事件')

  const terminal = document.createElement('div')
  terminal.addEventListener('contextmenu', (event: Event) => event.preventDefault())
  document.body.append(terminal)
  const textarea = document.createElement('textarea')
  terminal.append(textarea)
  view.rightClick(textarea)
  assert.deepEqual(view.labels(), [], '终端那套自己的菜单已经处理过，这里不能再弹一层')
  view.unmount()
})

test('links offer opening and copying, while non-http(s) addresses can only be copied', () => {
  const view = mount()
  const link = document.createElement('a')
  link.href = 'https://example.com/doc'
  link.textContent = '文档'
  document.body.append(link)
  view.rightClick(link)
  assert.deepEqual(view.labels(), ['edit.openLink', 'edit.copyLink'])
  view.choose('edit.openLink')
  assert.deepEqual(calls, ['openExternal:https://example.com/doc'])

  const local = document.createElement('a')
  local.href = 'file:///etc/passwd'
  document.body.append(local)
  view.rightClick(local)
  assert.deepEqual(view.labels(), ['edit.copyLink'])
  view.choose('edit.copyLink')
  assert.deepEqual(clipboard, ['file:///etc/passwd'])
  view.unmount()
})

test('images are copied by the host at the viewport point that was right-clicked', () => {
  const view = mount()
  const image = document.createElement('img')
  image.src = 'http://localhost/a.png'
  Object.defineProperty(image, 'currentSrc', { value: 'http://localhost/a.png' })
  document.body.append(image)
  view.rightClick(image, { x: 41.6, y: 99.2 })
  assert.deepEqual(view.labels(), ['edit.copyImage'])
  view.choose('edit.copyImage')
  assert.deepEqual(calls, ['copyImage:42,99'])
  view.unmount()
})

test('password fields offer no cut or copy', () => {
  const view = mount()
  const password = document.createElement('input')
  password.type = 'password'
  password.value = 'secret'
  document.body.append(password)
  view.rightClick(password)
  assert.deepEqual(view.labels(), ['edit.undo', 'edit.redo', 'edit.paste', 'edit.selectAll'])
  view.unmount()
})

test('fields without a readable selection, like number inputs, still get a usable menu', () => {
  const view = mount()
  const number = document.createElement('input')
  number.type = 'number'
  number.value = '42'
  document.body.append(number)
  view.rightClick(number)
  assert.deepEqual(view.items().map((item) => [item.childNodes[0]?.textContent, item.disabled]), [
    ['edit.undo', false], ['edit.redo', false], ['edit.cut', true], ['edit.copy', true], ['edit.paste', false], ['edit.selectAll', false],
  ])
  number.blur()
  view.choose('edit.paste')
  assert.equal(document.activeElement, number)
  assert.deepEqual(calls, ['command:paste'])
  view.unmount()
})

test('read-only and disabled fields count as plain text, not as editors', () => {
  const view = mount()
  const readonly = document.createElement('input')
  readonly.readOnly = true
  readonly.value = 'x'
  document.body.append(readonly)
  view.rightClick(readonly)
  assert.deepEqual(view.labels(), [])
  view.unmount()
})
