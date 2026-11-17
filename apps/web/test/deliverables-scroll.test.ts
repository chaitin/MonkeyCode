/**
 * [INPUT]: 真实成果卡片 DOM、受控横向几何和原生滚轮事件。
 * [OUTPUT]: 验证纵向滚轮转换、首尾与无溢出放行、滚动单位、原生手势保留和监听清理。
 * [POS]: 单行成果滚动回归；不调用真实宿主或网络。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import * as React from 'react'
import type { SessionDelivery } from '@monkeyai/protocol'
import { createMarkdownDom } from './helpers/markdown-dom.ts'
import { createSourceLoader, fakeTranslation } from './helpers/load-source.ts'

test('成果纵向滚轮横移，首尾交回对话并保留原生横滑与缩放', async t => {
  const dom = createMarkdownDom(), { createRoot } = await import('react-dom/client')
  const loader = createSourceLoader({
    'react-i18next': fakeTranslation(),
    '@/services/host': { host: { kind: 'browser' }, windowTarget: () => null },
    '@monkeyai/ui/components/button': { Button: 'button' },
    '@hugeicons/react': { HugeiconsIcon: () => null },
    '@hugeicons/core-free-icons': {},
  })
  const { DeliverableCards } = loader.load(loader.source('features/sessions/DeliverableCards.tsx')) as typeof import('../src/features/sessions/DeliverableCards')
  const mount = document.createElement('div'); document.body.append(mount); const root = createRoot(mount)
  t.after(async () => { await React.act(async () => root.unmount()); dom.close() })
  const record: SessionDelivery = {
    id: 'd', turnId: 't', messageId: 'a', toolCallId: 'd', at: 1, first: true, revision: 1, failed: [],
    presentation: { status: 'not_requested' },
    items: Array.from({ length: 8 }, (_, index) => ({ id: String(index), target: '/report' + index + '.pdf', title: '报告 ' + index, kind: 'file', index, verifiedAt: 1 })),
  }
  const render = (deliveries: SessionDelivery[]) => React.act(async () => root.render(React.createElement(DeliverableCards, { deliveries, sessionId: 's', cwd: '/work' })))
  await render([])
  assert.equal(mount.children.length, 0)
  await render([record])
  const row = mount.querySelector<HTMLDivElement>('.deliverables-list')!
  assert.equal(row.children.length, 8)
  assert.equal(row.tabIndex, 0)
  let width = 1200
  Object.defineProperties(row, {
    scrollWidth: { get: () => width },
    clientWidth: { get: () => 300 },
  })
  const wheel = (values: WheelEventInit) => {
    const event = new window.WheelEvent('wheel', { bubbles: true, cancelable: true, ...values })
    row.dispatchEvent(event)
    return event.defaultPrevented
  }
  assert.equal(wheel({ deltaY: -80 }), false)
  assert.equal(wheel({ deltaY: 80 }), true)
  assert.equal(row.scrollLeft, 80)
  assert.equal(wheel({ deltaY: -30 }), true)
  assert.equal(row.scrollLeft, 50)
  assert.equal(wheel({ deltaY: 2, deltaMode: 1 }), true)
  assert.equal(row.scrollLeft, 90)
  assert.equal(wheel({ deltaY: 1, deltaMode: 2 }), true)
  assert.equal(row.scrollLeft, 390)
  for (const gesture of [{ deltaX: 70, deltaY: 5 }, { deltaY: 80, ctrlKey: true }, { deltaY: 80, shiftKey: true }, { deltaY: 0 }]) {
    assert.equal(wheel(gesture), false)
    assert.equal(row.scrollLeft, 390)
  }
  assert.equal(wheel({ deltaY: 1000 }), true)
  assert.equal(row.scrollLeft, 900)
  assert.equal(wheel({ deltaY: 80 }), false)
  assert.equal(wheel({ deltaY: -1000 }), true)
  assert.equal(row.scrollLeft, 0)
  width = 300
  assert.equal(wheel({ deltaY: 80 }), false)
  assert.equal(row.scrollLeft, 0)
  width = 1200
  await render([])
  assert.equal(wheel({ deltaY: 80 }), false, '移除成果后清理旧节点监听')
  assert.equal(row.scrollLeft, 0)
})
