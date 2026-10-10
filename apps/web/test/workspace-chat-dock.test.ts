import { test } from 'node:test'
import assert from 'node:assert/strict'
import { createElement, act } from 'react'
import { createMarkdownDom } from './helpers/markdown-dom.ts'
import { createSourceLoader } from './helpers/load-source.ts'

test('the workspace chat grip drags the conversation card to the other side', async (t) => {
  const dom = createMarkdownDom()
  const { createRoot } = await import('react-dom/client')
  const loader = createSourceLoader({})
  const { WorkspaceChatDock } = loader.load(loader.source('app/shell/WorkspaceChatDock.tsx'))
  const sides: string[] = []
  const stage = document.createElement('div')
  stage.className = 'workspace-stage'
  stage.getBoundingClientRect = () => ({ left: 0, top: 0, width: 1000, height: 800, right: 1000, bottom: 800, x: 0, y: 0, toJSON() {} })
  const panel = document.createElement('div')
  panel.id = 'conversation'
  panel.getBoundingClientRect = () => ({ left: 8, top: 8, width: 400, height: 784, right: 408, bottom: 792, x: 8, y: 8, toJSON() {} })
  const card = document.createElement('div')
  card.className = 'workspace-stage-card'
  panel.append(card)
  stage.append(panel)
  document.body.append(stage)
  const root = createRoot(card)
  t.after(async () => {
    await act(async () => root.unmount())
    dom.close()
  })
  await act(async () => root.render(createElement(WorkspaceChatDock, { side: 'left', onSideChange: (side: string) => sides.push(side) })))
  const handle = stage.querySelector<HTMLButtonElement>('.workspace-chat-dock-handle')
  assert.ok(handle, '六个点抓手直接显示')

  const pointer = (type: string, x: number, y: number) => {
    const event = new window.Event(type, { bubbles: true })
    Object.defineProperties(event, { button: { value: 0 }, pointerId: { value: 1 }, clientX: { value: x }, clientY: { value: y } })
    return event
  }
  await act(async () => {
    handle.dispatchEvent(pointer('pointerdown', 24, 24))
    window.dispatchEvent(pointer('pointermove', 800, 40))
    assert.equal(stage.classList.contains('is-docking'), true)
    assert.equal(stage.getAttribute('data-dock-preview'), 'right')
    assert.equal(panel.style.position, 'fixed')
    window.dispatchEvent(pointer('pointerup', 800, 40))
  })
  assert.deepEqual(sides, ['right'])
  assert.equal(stage.classList.contains('is-docking'), false)
  assert.equal(document.querySelector('.design-chat-drag-shield'), null)
  assert.equal(panel.style.position, '')
  assert.ok(stage.querySelector('.workspace-chat-dock-handle'), '拖动后保留六个点抓手')
})
