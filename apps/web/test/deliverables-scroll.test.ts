/**
 * [INPUT]: 真实成果卡片 DOM、原生滚轮事件和不同数量的成果。
 * [OUTPUT]: 验证单项预览和工作区导航均不拦截对话滚动和缩放，仅有一项时没有更多按钮。
 * [POS]: 单项成果预览的滚动回归；不调用真实宿主或网络。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import * as React from 'react'
import type { SessionDelivery } from '@monkeyai/protocol'
import { createMarkdownDom } from './helpers/markdown-dom.ts'
import { createSourceLoader, fakeTranslation } from './helpers/load-source.ts'

test('成果预览不拦截对话滚动，一项隐藏更多入口且两项显示', async t => {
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
  const opened: unknown[][] = []
  const render = (deliveries: SessionDelivery[]) => React.act(async () => root.render(React.createElement(DeliverableCards, { deliveries, sessionId: 's', cwd: '/work', onOpenFile: (...args) => { opened.push(args) } })))
  await render([])
  assert.equal(mount.children.length, 0)
  for (const count of [1, 2]) {
    await render([{ ...record, items: record.items.slice(0, count) }])
    assert.equal(mount.querySelectorAll('.deliverable').length, 1)
    assert.equal(Boolean(mount.querySelector('.deliverables-toggle')), count > 1)
  }
  await render([record])
  const list = mount.querySelector<HTMLDivElement>('.deliverables-list')!
  const checkWheel = () => {
    for (const values of [{ deltaY: 80 }, { deltaY: -80 }, { deltaX: 70 }, { deltaY: 2, deltaMode: 1 }, { deltaY: 1, deltaMode: 2 }, { deltaY: 80, ctrlKey: true }, { deltaY: 80, shiftKey: true }]) {
      const event = new window.WheelEvent('wheel', { bubbles: true, cancelable: true, ...values })
      list.dispatchEvent(event)
      assert.equal(event.defaultPrevented, false)
      assert.equal(list.scrollLeft, 0)
    }
  }
  assert.equal(list.children.length, 1)
  checkWheel()
  await React.act(async () => mount.querySelector<HTMLButtonElement>('.deliverables-toggle')!.click())
  assert.equal(list.children.length, 1)
  assert.deepEqual(opened, [['.', { kind: 'directory', origin: { sessionId: 's', cwd: '/work' }, deliverables: record.items }]])
  checkWheel()
  await render([])
  assert.equal(mount.children.length, 0)
})
