/**
 * [INPUT]: 依赖悬停卡片计算、卡片组件和 DOM 替身。
 * [OUTPUT]: 验证分类、设备名、本地时间戳、落点不压住会话行，卡片同时画出标题、设备、分类和更新时间，以及菜单打开时卡片收起且不再弹出。
 * [POS]: 侧栏会话悬停卡片的行为回归。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import * as React from 'react'
import { createMarkdownDom } from './helpers/markdown-dom.ts'
import { createSourceLoader, fakeTranslation } from './helpers/load-source.ts'
import { UI_TEST_TIMEOUT } from './helpers/timeouts.ts'

const overlaps = (anchor: { left: number; right: number; top: number; bottom: number }, card: { width: number; height: number }, placed: { left: number; top: number }) =>
  placed.left < anchor.right && placed.left + card.width > anchor.left && placed.top < anchor.bottom && placed.top + card.height > anchor.top

test('session hover card uses the project, exact local time, and stays off the row', async () => {
  const loader = createSourceLoader({})
  const card = loader.load(loader.source('app/shell/session-hover-card.ts'))
  const stamp = new Date(2026, 9, 14, 21, 14, 22)

  assert.equal(card.formatSessionStamp(stamp.toISOString()), '2026/10/14 21:14:22')
  assert.equal(card.formatSessionStamp('not-a-date'), null)
  assert.equal(card.sessionHoverLocation({ transport: 'local', name: 'ignored' }, '这台电脑'), '这台电脑')
  assert.equal(card.sessionHoverLocation({ transport: 'relay', name: '工作室电脑' }, '这台电脑'), '工作室电脑')
  assert.equal(card.sessionHoverLocation({ transport: 'relay', name: '  ' }, '这台电脑'), '这台电脑')

  const labels = { poster: '海报设计' }
  assert.equal(card.sessionHoverCategory({ projectName: '日常办公', designType: 'poster', labels, designFallback: '设计任务', standardLabel: '普通任务' }), '日常办公')
  assert.equal(card.sessionHoverCategory({ designType: 'poster', labels, designFallback: '设计任务', standardLabel: '普通任务' }), '海报设计')
  assert.equal(card.sessionHoverCategory({ designType: 'unknown', labels, designFallback: '设计任务', standardLabel: '普通任务' }), '设计任务')
  assert.equal(card.sessionHoverCategory({ labels, designFallback: '设计任务', standardLabel: '普通任务' }), '普通任务')

  const wide = { width: 240, height: 96 }
  const rightAnchor = { left: 0, top: 100, right: 200, bottom: 128, width: 200, height: 28 }
  const right = card.placeSessionHoverCard(rightAnchor, wide, { width: 1000, height: 800 })
  assert.equal(right.side, 'right')
  assert.equal(overlaps(rightAnchor, wide, right), false)

  const leftAnchor = { left: 760, top: 100, right: 960, bottom: 128, width: 200, height: 28 }
  const left = card.placeSessionHoverCard(leftAnchor, wide, { width: 1000, height: 800 })
  assert.equal(left.side, 'left')
  assert.equal(overlaps(leftAnchor, wide, left), false)

  const belowAnchor = { left: 8, top: 40, right: 220, bottom: 68, width: 212, height: 28 }
  const below = card.placeSessionHoverCard(belowAnchor, wide, { width: 300, height: 400 })
  assert.equal(below.side, 'below')
  assert.equal(overlaps(belowAnchor, wide, below), false)
})

test('session hover card renders title, device, category and update time together', { timeout: UI_TEST_TIMEOUT }, async () => {
  const dom = createMarkdownDom()
  const { createRoot } = await import('react-dom/client')
  const loader = createSourceLoader({
    'react-i18next': fakeTranslation(),
    '@hugeicons/react': { HugeiconsIcon: ({ icon }: { icon?: string }) => React.createElement('span', { 'data-icon': icon }) },
    '@hugeicons/core-free-icons': { ComputerIcon: 'computer', Calendar03Icon: 'calendar' },
    '@/services/host': { windowTarget: () => ({ transport: 'relay', name: '工作室电脑' }) },
  })
  const { SessionHoverCard } = loader.load(loader.source('app/shell/SessionHoverCard.tsx'))
  const container = document.createElement('div')
  document.body.append(container)
  const root = createRoot(container)
  const stamp = new Date(2026, 9, 14, 21, 14, 22).toISOString()
  try {
    await React.act(async () => {
      root.render(React.createElement(SessionHoverCard, {
        id: 'card',
        anchor: { left: 0, top: 40, right: 180, bottom: 68, width: 180, height: 28 },
        title: '算命咨询：事业与感情运势',
        projectName: '日常办公',
        designType: 'poster',
        updatedAt: stamp,
        onPointerEnter() {},
        onPointerLeave() {},
      }))
    })
    const tooltip = document.querySelector('[role="tooltip"]')
    assert.ok(tooltip)
    assert.match(tooltip!.textContent ?? '', /算命咨询：事业与感情运势/)
    assert.match(tooltip!.textContent ?? '', /工作室电脑/)
    assert.match(tooltip!.textContent ?? '', /日常办公/)
    assert.match(tooltip!.textContent ?? '', /nav\.sessionUpdated time=2026\/10\/14 21:14:22/)
    assert.equal(tooltip!.querySelector('[data-icon="computer"]') !== null, true)
    assert.equal(tooltip!.querySelector('[data-icon="calendar"]') !== null, true)
    const box = tooltip!.getBoundingClientRect()
    const row = { left: 0, top: 40, right: 180, bottom: 68 }
    const coversRow = box.width > 0 && box.left < row.right && box.right > row.left && box.top < row.bottom && box.bottom > row.top
    assert.equal(coversRow, false)
  } finally {
    await React.act(async () => root.unmount())
    dom.close()
  }
})

test('session hover card closes when the row menu opens and stays closed while it is open', { timeout: UI_TEST_TIMEOUT }, async () => {
  const dom = createMarkdownDom()
  const { createRoot } = await import('react-dom/client')
  const loader = createSourceLoader({
    'react-i18next': fakeTranslation(),
    '@hugeicons/react': { HugeiconsIcon: () => null },
    '@hugeicons/core-free-icons': { ComputerIcon: 'computer', Calendar03Icon: 'calendar' },
    '@/services/host': { windowTarget: () => null },
  })
  const { useSessionHoverCard } = loader.load(loader.source('app/shell/SessionHoverCard.tsx'))
  const container = document.createElement('div')
  document.body.append(container)
  const root = createRoot(container)
  function Probe({ disabled }: { disabled: boolean }) {
    const hover = useSessionHoverCard(disabled)
    return React.createElement('div', null,
      React.createElement('button', {
        type: 'button',
        'data-open': '',
        onClick: (event: React.MouseEvent<HTMLButtonElement>) => hover.onRowFocus(event.currentTarget),
      }),
      React.createElement('span', { 'data-anchor': hover.anchor ? 'open' : 'closed' }),
    )
  }
  const anchor = () => container.querySelector('[data-anchor]')!.getAttribute('data-anchor')
  try {
    await React.act(async () => { root.render(React.createElement(Probe, { disabled: false })) })
    await React.act(async () => {
      container.querySelector('[data-open]')!.dispatchEvent(new window.MouseEvent('click', { bubbles: true }))
      await new Promise(resolve => setTimeout(resolve, 0))
    })
    assert.equal(anchor(), 'open')
    await React.act(async () => { root.render(React.createElement(Probe, { disabled: true })) })
    assert.equal(anchor(), 'closed', 'an open menu closes the card without waiting for the pointer to leave')
    await React.act(async () => {
      container.querySelector('[data-open]')!.dispatchEvent(new window.MouseEvent('click', { bubbles: true }))
      await new Promise(resolve => setTimeout(resolve, 20))
    })
    assert.equal(anchor(), 'closed', 'the card does not reopen while the menu stays open')
  } finally {
    await React.act(async () => root.unmount())
    dom.close()
  }
})
