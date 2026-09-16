import { test } from 'node:test'
import assert from 'node:assert/strict'
import { act, createElement } from 'react'
import { createMarkdownDom } from './helpers/markdown-dom.ts'
import { createSourceLoader } from './helpers/load-source.ts'

async function fixture(t: any) {
  const dom = createMarkdownDom()
  const { createRoot } = await import('react-dom/client')
  const loader = createSourceLoader({})
  const { useListReorder } = loader.load(loader.source('shared/ui/useListReorder.ts'))
  const { ListDropIndicator } = loader.load(loader.source('shared/ui/ListDropIndicator.tsx'))
  const moves: { list: string; id: string; beforeId: string | null }[] = []
  let disabled = false
  let ids = ['a', 'b', 'c']
  let escaped = 0
  function List({ name }: { name: string }) {
    const reorder = useListReorder({ ids, disabled, onMove: (id: string, beforeId: string | null) => { moves.push({ list: name, id, beforeId }) } })
    return createElement('ol', { 'data-list': name, ...reorder.listProps }, ids.map(id => createElement('li', { key: id, ...reorder.itemProps(id) },
      createElement('button', reorder.handleProps(id), id), createElement(ListDropIndicator, { placement: reorder.placement(id) }))))
  }
  const container = document.createElement('div')
  document.body.append(container)
  const root = createRoot(container)
  const render = async () => act(async () => root.render(createElement('div', { onKeyDown: () => { escaped++ } }, createElement(List, { name: 'one' }), createElement(List, { name: 'two' }))))
  t.after(async () => { await act(async () => root.unmount()); dom.close() })
  await render()
  const list = (name = 'one') => container.querySelector<HTMLElement>(`[data-list="${name}"]`)!
  const item = (id: string, name = 'one') => list(name).querySelector<HTMLElement>(`[data-reorder-item="${id}"]`)!
  const handle = (id: string, name = 'one') => item(id, name).querySelector('button')!
  for (const name of ['one', 'two']) ids.forEach((id, index) => { handle(id, name).getBoundingClientRect = () => ({ top: index * 60, height: 28 }) as DOMRect })
  const transfer = { setData() {}, effectAllowed: '', dropEffect: '' }
  const drag = async (target: Element, type: string, clientY = 0) => act(async () => {
    target.dispatchEvent(Object.assign(new window.MouseEvent(type, { bubbles: true, cancelable: true, clientY }), { dataTransfer: transfer }))
  })
  return { container, moves, list, item, handle, drag, escaped: () => escaped, configure: async (next: { disabled?: boolean; ids?: string[] }) => { disabled = next.disabled ?? disabled; ids = next.ids ?? ids; await render() } }
}

test('shared reorder resolves list gaps and isolates independent lists even when IDs match', async t => {
  const f = await fixture(t)
  await f.drag(f.handle('c'), 'dragstart')
  await f.drag(f.list(), 'dragover', 40)
  assert.ok(f.item('b').querySelector('.list-drop-indicator'))
  await f.drag(f.list(), 'drop', 40)
  assert.deepEqual(f.moves, [{ list: 'one', id: 'c', beforeId: 'b' }])
  await f.drag(f.handle('a'), 'dragstart')
  await f.drag(f.item('c', 'two'), 'dragover', 130)
  await f.drag(f.item('c', 'two'), 'drop', 130)
  assert.equal(f.list('two').querySelector('.list-drop-indicator'), null)
  assert.equal(f.moves.length, 1)
  await f.drag(f.handle('a'), 'dragend')
})

test('Escape cancels a drag without reaching application shortcuts, while ordinary Escape still bubbles', async t => {
  const f = await fixture(t)
  await f.drag(f.handle('a'), 'dragstart')
  await f.drag(f.item('c'), 'dragover', 125)
  assert.ok(f.container.querySelector('.list-drop-indicator'))
  const escape = new window.KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true })
  await act(async () => { f.handle('a').dispatchEvent(escape) })
  assert.equal(escape.defaultPrevented, true)
  assert.equal(f.escaped(), 0)
  assert.equal(f.container.querySelector('.list-drop-indicator'), null)
  assert.equal(f.item('a').hasAttribute('data-dragging'), false)
  await act(async () => { f.handle('a').dispatchEvent(new window.KeyboardEvent('keydown', { key: 'Escape', bubbles: true })) })
  assert.equal(f.escaped(), 1)
})

test('disabling the list or removing the source during a gesture prevents a stale move', async t => {
  const f = await fixture(t)
  await f.drag(f.handle('a'), 'dragstart')
  await f.drag(f.item('c'), 'dragover', 125)
  await f.configure({ disabled: true })
  assert.equal(f.container.querySelector('.list-drop-indicator'), null)
  await f.drag(f.item('c'), 'drop', 125)
  assert.deepEqual(f.moves, [])
  await f.configure({ disabled: false })
  await f.drag(f.handle('a'), 'dragstart')
  await f.configure({ ids: ['b', 'c'] })
  await f.drag(f.item('c'), 'drop', 125)
  assert.deepEqual(f.moves, [])
})
