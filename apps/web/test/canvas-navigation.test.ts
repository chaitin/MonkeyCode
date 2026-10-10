import { test } from 'node:test'
import assert from 'node:assert/strict'
import { createRequire } from 'node:module'
import * as React from 'react'
import { createMarkdownDom } from './helpers/markdown-dom.ts'
import { createSourceLoader } from './helpers/load-source.ts'

const Passthrough = ({ children }: { children?: React.ReactNode }) => React.createElement(React.Fragment, null, children)

test('minimap renders radar waves for active nodes and highlights completed nodes', async t => {
  const dom = createMarkdownDom()
  const { createRoot } = createRequire(import.meta.url)('react-dom/client')
  const loader = createSourceLoader({
    '@monkeyai/ui/components/dropdown-menu': {
      DropdownMenu: Passthrough,
      DropdownMenuTrigger: Passthrough,
      DropdownMenuContent: Passthrough,
      DropdownMenuItem: Passthrough,
      DropdownMenuSeparator: Passthrough,
      DropdownMenuShortcut: Passthrough,
    },
    './CanvasSettings': { CanvasSettingsButton: () => null, CanvasSettingsPanel: () => null },
  })
  const { CanvasNavigation } = loader.load(loader.source('features/design-canvas/CanvasNavigation.tsx'))
  const container = document.createElement('div')
  document.body.append(container)
  const root = createRoot(container)
  t.after(async () => { await React.act(async () => root.unmount()); dom.close() })

  const nodes = [
    { id: 'running', type: 'html', entry: 'running/index.html', x: 0, y: 0, width: 100, height: 100, zIndex: 0 },
    { id: 'completed', type: 'html', entry: 'completed/index.html', x: 120, y: 0, width: 100, height: 100, zIndex: 1 },
    { id: 'focused', type: 'html', entry: 'focused/index.html', x: 240, y: 0, width: 100, height: 100, zIndex: 2 },
  ]
  await React.act(async () => root.render(React.createElement(CanvasNavigation, {
    viewport: { current: null }, nodes, offset: { x: 0, y: 0 }, scale: 1, fitMode: false,
    focusedNodeId: 'focused', activeNodeIds: new Set(['running']), completedNodeIds: new Set(['completed']),
    appearance: {}, onAppearance: () => {}, onView: () => {},
  })))
  await React.act(async () => container.querySelector<HTMLButtonElement>('button[title="小地图"]')!.click())

  const running = container.querySelector('[data-minimap-node="running"]')!
  assert.equal(running.getAttribute('data-minimap-state'), 'running')
  assert.equal(running.querySelectorAll('.design-minimap-node-radar').length, 1)
  assert.equal(container.querySelector('.design-canvas-minimap svg')?.getAttribute('viewBox'), '0 0 176 132')
  assert.equal(container.querySelector('[data-minimap-node="completed"]')?.getAttribute('data-minimap-state'), 'completed')
  assert.equal(container.querySelector('[data-minimap-node="focused"]')?.getAttribute('data-minimap-state'), 'focused')
})
