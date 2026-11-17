/**
 * [INPUT]: 页面展示接线、真实 React 生命周期与可控预览准备。
 * [OUTPUT]: 验证前台、关闭、异步竞争、新输入和失败均不抢开。
 * [POS]: 页面组合策略的独立回归；不调用真实 Office 或账号服务。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import * as React from 'react'
import type { SessionDeliveryNotification, StoredMessage } from '@monkeyai/protocol'
import { DeliveryPresentations } from '../src/features/sessions/delivery-presentation.ts'
import { emptyView } from '../src/features/sessions/transcript.ts'
import { createMarkdownDom } from './helpers/markdown-dom.ts'
import { createSourceLoader } from './helpers/load-source.ts'

for (const scenario of ['ready', 'background', 'closed-before', 'steer-closed-before', 'closed-during', 'new-input', 'failure', 'unsupported', 'remote-localhost']) {
  test('首次展示页面策略 ' + scenario, async t => {
    const dom = createMarkdownDom(), { createRoot } = await import('react-dom/client')
    Object.defineProperty(document, 'visibilityState', { configurable: true, value: 'visible' })
    document.hasFocus = () => scenario !== 'background'
    const presentations = new DeliveryPresentations()
    const view = { ...emptyView('s', '/w'), messages: [{ id: 'u', role: 'user' as const, at: 1, queueMessageId: 'input', parts: [] }, { id: 'a', role: 'assistant' as const, turnId: 'turn', at: 2, parts: [{ type: 'text' as const, text: '报告完成' }] }] as StoredMessage[] }
    const state = { ready: true, views: { s: view }, subagent: null }
    let workspaceChanged!: (next: any, previous: any) => void
    let finish!: (value: { id: string; url: string }) => void
    const preparing = new Promise<{ id: string; url: string }>(resolve => { finish = resolve })
    const opened: unknown[][] = [], revoked: string[] = []
    let preparations = 0
    const loader = createSourceLoader({
      '@/features/sessions/delivery-presentation': { deliveryPresentations: presentations },
      '@/features/sessions/store': { useSessions: { getState: () => state } },
      '@/features/workspace/store': { useWorkspacePanel: { subscribe: (callback: typeof workspaceChanged) => { workspaceChanged = callback; return () => {} } } },
      '@/services/acp': { connect: async () => ({}) },
      '@/services/acp/files': { clientFiles: { office: async () => { preparations++; if (scenario === 'failure') throw new Error('预览不可用'); return preparing } } },
      '@/services/host': { windowTarget: () => scenario === 'remote-localhost' ? { transport: 'relay' } : null, host: { kind: 'electron', officePreview: { revoke: async (url: string) => { revoked.push(url) } } } },
      '@/shared/file-preview': { htmlRequiresServer: () => false },
    })
    const { useDeliverablePresentation } = loader.load(loader.source('pages/useDeliverablePresentation.ts')) as typeof import('../src/pages/useDeliverablePresentation')
    const mount = document.createElement('div'); document.body.append(mount); const root = createRoot(mount)
    function Page() { useDeliverablePresentation('s', 'account', (...args) => { opened.push(args) }, url => opened.push([url])); return null }
    await React.act(async () => root.render(React.createElement(Page)))
    t.after(async () => { await React.act(async () => root.unmount()); dom.close() })
    const notification: SessionDeliveryNotification = { sessionId: 's', eventSeq: 1, present: true, delivery: { id: 'call', toolCallId: 'call', turnId: 'turn', messageId: 'a', inputId: 'input', at: 1, revision: 1, first: true, failed: [], presentation: { status: 'pending' }, items: [{ id: 'report', target: '/report.pdf', title: '报告', kind: 'file', index: 0, verifiedAt: 1, preview: 'pdf' }] } }
    if (scenario === 'unsupported') notification.delivery.items[0]!.preview = undefined
    if (scenario === 'remote-localhost') notification.delivery.items[0] = { ...notification.delivery.items[0]!, kind: 'url', preview: 'web', loopback: true, target: 'http://localhost:3000' }
    const close = () => workspaceChanged({ views: { 'account:s': {} }, visible: false }, { views: { 'account:s': {} }, visible: true })
    if (scenario === 'closed-before') close()
    if (scenario === 'steer-closed-before') {
      view.messages.push({ id: 'steer', role: 'user', at: 3, queueMessageId: 'steer', origin: { type: 'steer', state: 'received' }, parts: [] }, { id: 'a-steer', role: 'assistant', at: 4, parts: [] })
      close()
      view.messages.at(-1)!.turnId = 'turn'
    }
    const result = presentations.present(notification)
    await Promise.resolve(); await Promise.resolve()
    if (scenario === 'closed-during') close()
    if (scenario === 'new-input') state.views.s.messages = [{ id: 'new', role: 'user', at: 3, queueMessageId: 'new-input', parts: [] }]
    finish({ id: 'preview', url: 'preview:fixture' })
    const receipt = await result
    assert.equal(receipt?.status, scenario === 'ready' ? 'dispatched' : scenario === 'failure' ? 'failed' : 'skipped')
    assert.equal(opened.length, scenario === 'ready' ? 1 : 0)
    if (['ready', 'closed-during', 'new-input'].includes(scenario)) assert.deepEqual(revoked, ['preview:fixture'])
    if (['background', 'closed-before', 'steer-closed-before', 'unsupported', 'remote-localhost'].includes(scenario)) assert.equal(preparations, 0)
  })
}
