/**
 * [INPUT]: 缺少设备引用的真实成果卡片、输入框草稿和本机/远程宿主边界。
 * [OUTPUT]: 验证本机产物可追加、去重并手动发送，兼容特殊字符、Windows 和 UNC 路径，远程缺引用时不回退本机。
 * [POS]: 本机成果添加回归；与已有设备附件测试分离，不读取真实文件。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { pathToFileURL } from 'node:url'
import * as React from 'react'
import type { DeviceTarget, SessionDelivery } from '@monkeyai/protocol'
import { createMarkdownDom } from './helpers/markdown-dom.ts'
import { createSourceLoader, fakeTranslation } from './helpers/load-source.ts'
import { fixture } from './helpers/composer.ts'
import { peekDraft } from '../src/features/sessions/drafts.ts'

const localTarget: DeviceTarget = { serverId: 'aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa', userId: 'bbbbbbbb-bbbb-bbbb-bbbb-bbbbbbbbbbbb', machineId: 'cccccccc-cccc-cccc-cccc-cccccccccccc', transport: 'local', name: '本机' }

test('没有设备引用的本机成果可追加到草稿并手动发送', async t => {
  const cases = [
    { label: '工作区相对路径', target: 'reports/report.pdf', cwd: '/work', absolute: '/work/reports/report.pdf', windows: false, device: localTarget },
    { label: '中文空格及特殊字符', target: '/work/reports/报告 #100%?.png', cwd: '/work', absolute: '/work/reports/报告 #100%?.png', windows: false, device: localTarget },
    { label: '已有文件 URL', target: pathToFileURL('/work/reports/报告 #100%.png', { windows: false }).href, cwd: '/work', absolute: '/work/reports/报告 #100%.png', windows: false, device: localTarget },
    { label: 'Windows 盘符路径', target: 'C:\\work\\reports\\报告 #100%.pdf', cwd: 'C:\\work', absolute: 'C:\\work\\reports\\报告 #100%.pdf', windows: true, device: localTarget },
    { label: 'Windows 共享路径', target: '\\\\fileserver\\shared\\reports\\报告 #100%.pdf', cwd: '\\\\fileserver\\shared', absolute: '\\\\fileserver\\shared\\reports\\报告 #100%.pdf', windows: true, device: localTarget },
    { label: '旧本机窗口未提供设备目标', target: '/work/report.pdf', cwd: '/work', absolute: '/work/report.pdf', windows: false, device: null },
  ]
  for (const scenario of cases) await t.test(scenario.label, async t => {
    const dom = createMarkdownDom(), { createRoot } = await import('react-dom/client')
    const f = fixture(), sent: unknown[][] = []
    const composer = f.mount('local-delivery', { onSubmit: async (...values: unknown[]) => { sent.push(values) } })
    composer.text('保留已有要求'); composer.inputs()
    const loader = createSourceLoader({
      'react-i18next': fakeTranslation(),
      '@/services/host': { host: { kind: 'electron' }, windowTarget: () => scenario.device },
      '@monkeyai/ui/components/button': { Button: 'button' },
      '@hugeicons/react': { HugeiconsIcon: () => null },
      '@hugeicons/core-free-icons': {},
    })
    const { DeliverableCards } = loader.load(loader.source('features/sessions/DeliverableCards.tsx')) as typeof import('../src/features/sessions/DeliverableCards')
    const record: SessionDelivery = { id: 'd', turnId: 't', messageId: 'a', toolCallId: 'd', at: 1, first: true, revision: 1, failed: [], presentation: { status: 'not_requested' }, items: [{ id: 'file', target: scenario.target, title: '产物', kind: 'file', index: 0, verifiedAt: 1 }] }
    const mount = document.createElement('div'); document.body.append(mount); const root = createRoot(mount)
    t.after(async () => { await React.act(async () => root.unmount()); dom.close() })
    const added: unknown[][] = []
    await React.act(async () => root.render(React.createElement(DeliverableCards, {
      deliveries: [record], sessionId: 's', cwd: scenario.cwd,
      onAddToChat: (text, files) => {
        added.push([text, files])
        composer.props.ref.current.insertMessage(text, files)
      },
    })))
    await dom.settle()
    const add = async () => {
      await React.act(async () => mount.querySelector<HTMLButtonElement>('.deliverable-more')!.click())
      await dom.settle()
      const item = [...document.querySelectorAll<HTMLElement>('[role="menuitem"]')][1]
      assert.notEqual(item.getAttribute('aria-disabled'), 'true', '本机成果不能因缺少设备引用而置灰')
      await React.act(async () => item.click())
      await dom.settle()
      assert.equal(document.querySelectorAll('[role="menu"]').length, 0, '追加完成后菜单已经退出')
      composer.inputs()
    }
    const expected = { name: scenario.absolute.replaceAll('\\', '/').split('/').at(-1)!, uri: pathToFileURL(scenario.absolute, { windows: scenario.windows }).href }
    await add()
    assert.deepEqual(added, [['', [expected]]])
    assert.deepEqual(peekDraft('local-delivery')!.files, [expected])
    await add()
    assert.deepEqual(peekDraft('local-delivery')!.files, [expected], '重复添加不能产生重复附件')
    assert.equal(peekDraft('local-delivery')!.text, '保留已有要求')
    assert.deepEqual(sent, [], '添加产物不能自动发送')
    composer.key()
    await Promise.resolve()
    assert.equal(sent.length, 1, '仍由用户主动发送')
    assert.equal(sent[0]![0], '保留已有要求')
    assert.deepEqual(sent[0]![1], [expected])
  })
})

test('远程窗口和浏览器不能把缺少设备引用的产物当作本机附件', async t => {
  for (const scenario of [
    { label: '远程桌面窗口', kind: 'electron', device: { ...localTarget, transport: 'relay' as const } },
    { label: '独立浏览器', kind: 'web', device: null },
  ]) await t.test(scenario.label, async t => {
    const dom = createMarkdownDom(), { createRoot } = await import('react-dom/client')
    const added: unknown[][] = []
    const loader = createSourceLoader({
      'react-i18next': fakeTranslation(),
      '@/services/host': { host: { kind: scenario.kind }, windowTarget: () => scenario.device },
      '@monkeyai/ui/components/button': { Button: 'button' },
      '@hugeicons/react': { HugeiconsIcon: () => null },
      '@hugeicons/core-free-icons': {},
    })
    const { DeliverableCards } = loader.load(loader.source('features/sessions/DeliverableCards.tsx')) as typeof import('../src/features/sessions/DeliverableCards')
    const record: SessionDelivery = { id: 'd', turnId: 't', messageId: 'a', toolCallId: 'd', at: 1, first: true, revision: 1, failed: [], presentation: { status: 'not_requested' }, items: [{ id: 'file', target: '/work/report.pdf', title: '产物', kind: 'file', index: 0, verifiedAt: 1 }] }
    const mount = document.createElement('div'); document.body.append(mount); const root = createRoot(mount)
    t.after(async () => { await React.act(async () => root.unmount()); dom.close() })
    await React.act(async () => root.render(React.createElement(DeliverableCards, { deliveries: [record], sessionId: 's', cwd: '/work', onAddToChat: (...values) => added.push(values) })))
    await dom.settle()
    await React.act(async () => mount.querySelector<HTMLButtonElement>('.deliverable-more')!.click())
    await dom.settle()
    const item = [...document.querySelectorAll<HTMLElement>('[role="menuitem"]')][1]
    assert.equal(item.getAttribute('aria-disabled'), 'true')
    await React.act(async () => item.click())
    await dom.settle()
    assert.deepEqual(added, [])
  })
})
