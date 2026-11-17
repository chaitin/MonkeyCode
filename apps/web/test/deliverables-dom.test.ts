/**
 * [INPUT]: 真实成果卡片 DOM、执行设备引用和打开回调。
 * [OUTPUT]: 验证固定一项、更多产物显示完整数量并导航至工作区、设备身份、源码入口及远程回环拒绝。
 * [POS]: 卡片交互回归；不调用真实宿主或网络。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import * as React from 'react'
import type { SessionDelivery } from '@monkeyai/protocol'
import { createMarkdownDom } from './helpers/markdown-dom.ts'
import { createSourceLoader, fakeTranslation } from './helpers/load-source.ts'

test('成果固定一项且更多产物打开工作区，点击保留设备引用和来源', async t => {
  const dom = createMarkdownDom(), { createRoot } = await import('react-dom/client')
  let remote = false
  const loader = createSourceLoader({ 'react-i18next': fakeTranslation(), '@/services/host': { host: { kind: 'browser' }, windowTarget: () => remote ? { transport: 'relay' } : null }, '@monkeyai/ui/components/button': { Button: 'button' }, '@hugeicons/react': { HugeiconsIcon: () => null }, '@hugeicons/core-free-icons': { File01Icon: [], ArrowRight01Icon: [] } })
  const { DeliverableCards } = loader.load(loader.source('features/sessions/DeliverableCards.tsx')) as typeof import('../src/features/sessions/DeliverableCards')
  const mount = document.createElement('div'); document.body.append(mount); const root = createRoot(mount)
  t.after(async () => { await React.act(async () => root.unmount()); dom.close() })
  const ref = { serverId: 'aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa', userId: 'bbbbbbbb-bbbb-bbbb-bbbb-bbbbbbbbbbbb', machineId: 'cccccccc-cccc-cccc-cccc-cccccccccccc', sessionId: 's', path: 'report.pdf' }
  const record: SessionDelivery = { id: 'd', turnId: 't', messageId: 'a', toolCallId: 'd', at: 1, first: true, revision: 1, failed: [], presentation: { status: 'not_requested' }, items: Array.from({ length: 8 }, (_, index) => ({ id: String(index), target: '/report' + index + '.pdf', title: '报告 ' + index, kind: 'file', index, preview: 'pdf', verifiedAt: 1, fileRef: ref })) }
  const opened: unknown[][] = []
  const render = () => React.act(async () => root.render(React.createElement(DeliverableCards, { deliveries: [record], sessionId: 's', cwd: '/w', onOpenFile: (...args) => { opened.push(args) }, onOpenBrowser: url => opened.push([url]) })))
  await render()
  assert.equal(mount.querySelectorAll('.deliverable').length, 1)
  const toggle = mount.querySelector<HTMLButtonElement>('.deliverables-toggle')!
  assert.equal(toggle.textContent, 'deliverables.showAll count=8')
  assert.equal(toggle.getAttribute('aria-expanded'), null)
  assert.equal(toggle.getAttribute('aria-controls'), null)
  await React.act(async () => toggle.click())
  assert.equal(mount.querySelectorAll('.deliverable').length, 1)
  assert.equal(toggle.textContent, 'deliverables.showAll count=8')
  assert.deepEqual(opened.shift(), ['.', { kind: 'directory', origin: { sessionId: 's', cwd: '/w' }, deliverables: record.items }])
  await React.act(async () => mount.querySelector<HTMLButtonElement>('.deliverable button')!.click())
  assert.deepEqual(opened[0], ['/report0.pdf', { label: '报告 0', fileRef: ref, origin: { sessionId: 's', cwd: '/w' }, mode: 'preview' }])
  record.items = [{ id: 'web', target: 'http://localhost:3000', title: '预览应用', kind: 'url', index: 0, verifiedAt: 1, loopback: true }]
  remote = true
  await render()
  assert.equal(mount.querySelector('.deliverables-toggle'), null)
  assert.equal(mount.querySelector('a'), null)
  assert.equal(mount.querySelector<HTMLButtonElement>('.deliverable button')!.disabled, true)
  assert.match(mount.textContent!, /deliverables.remoteLoopback/)
})
