/**
 * [INPUT]: 真实成果卡片、公共下拉菜单、输入框句柄与设备、剪贴板边界替身。
 * [OUTPUT]: 验证本机系统定位、不回退应用内目录、独立点击、焦点恢复、设备边界、草稿追加及附件门禁。
 * [POS]: 成果卡片菜单回归；不访问真实文件、剪贴板或账号。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import * as React from 'react'
import type { SessionDelivery } from '@monkeyai/protocol'
import { deviceFileKey, ErrorCode } from '@monkeyai/protocol'
import { createMarkdownDom } from './helpers/markdown-dom.ts'
import { createSourceLoader, initTestI18n } from './helpers/load-source.ts'
import { fixture } from './helpers/composer.ts'
import { peekDraft } from '../src/features/sessions/drafts.ts'

const fileRef = { serverId: 'aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa', userId: 'bbbbbbbb-bbbb-bbbb-bbbb-bbbbbbbbbbbb', machineId: 'cccccccc-cccc-cccc-cccc-cccccccccccc', sessionId: 's', path: 'reports/report.pdf' }
const attachment = { name: 'report.pdf', uri: 'device-file:' + deviceFileKey(fileRef), fileRef }

test('本机产物支持系统打开，菜单操作不误触预览并保留设备和焦点边界', async t => {
  const dom = createMarkdownDom(), { createRoot } = await import('react-dom/client')
  let transport: 'local' | 'relay' = 'local', mismatch = false, copyFails = false
  const reveals: string[] = [], copies: string[] = [], feedback: string[] = [], opened: unknown[][] = [], added: unknown[][] = []
  const external: string[] = []
  Object.defineProperty(navigator, 'clipboard', { configurable: true, value: { writeText: async (value: string) => { if (copyFails) throw new Error('拒绝复制'); copies.push(value) } } })
  const language = await initTestI18n('en-US', 'ar')
  const loader = createSourceLoader({
    '@/services/host': { host: { kind: 'electron', platform: 'darwin', openFileInDefaultApp: async (path: string) => { external.push(path) }, revealInFolder: async (path: string) => { reveals.push(path) } }, windowTarget: () => ({ ...fileRef, machineId: mismatch ? 'dddddddd-dddd-dddd-dddd-dddddddddddd' : fileRef.machineId, transport, name: '执行设备' }) },
    '@/shared/notify-error': { notifyError: (error: unknown) => { throw error } },
    sonner: { toast: { success: (value: string) => feedback.push(value), error: (value: string) => feedback.push(value) } },
    '@monkeyai/ui/components/button': { Button: 'button' },
    '@hugeicons/react': { HugeiconsIcon: () => null },
    '@hugeicons/core-free-icons': {},
  })
  const { DeliverableCards } = loader.load(loader.source('features/sessions/DeliverableCards.tsx')) as typeof import('../src/features/sessions/DeliverableCards')
  const record: SessionDelivery = { id: 'd', turnId: 't', messageId: 'a', toolCallId: 'd', at: 1, first: true, revision: 1, failed: [], explanation: '不要重复显示说明', presentation: { status: 'not_requested' }, items: [{ id: 'file', target: '/work/reports/report.pdf', title: '报告', kind: 'file', index: 0, preview: 'pdf', verifiedAt: 1, fileRef }] }
  const mount = document.createElement('div'); document.body.append(mount); const root = createRoot(mount)
  t.after(async () => { await React.act(async () => root.unmount()); dom.close() })
  const render = async () => { await React.act(async () => root.render(React.createElement(DeliverableCards, { deliveries: [record], sessionId: 's', cwd: '/work', onOpenFile: (...args) => opened.push(args), onAddToChat: (...args) => added.push(args) }))); await dom.settle() }
  const trigger = () => mount.querySelector<HTMLButtonElement>('.deliverable-more')!
  const items = () => [...document.querySelectorAll<HTMLElement>('[role="menuitem"]')]
  const open = async () => { await React.act(async () => trigger().click()); await dom.settle() }
  const choose = async (index: number) => { await React.act(async () => items()[index].click()); await dom.settle() }
  await render()
  assert.doesNotMatch(mount.textContent!, /不要重复显示说明|deliverables.count/)
  assert.equal(mount.querySelector('.deliverable-link')!.contains(trigger()), false, '主操作和菜单按钮不能嵌套')
  await open()
  assert.deepEqual(items().map(item => item.textContent), ['Open in default app', 'Show in Finder', 'Add to draft', 'Copy path'])
  await choose(0)
  assert.deepEqual(external, ['/work/reports/report.pdf'])
  assert.deepEqual(reveals, [])
  assert.deepEqual(opened, [])
  await open(); await choose(1)
  assert.deepEqual(reveals, ['/work/reports/report.pdf'])
  assert.deepEqual(opened, [], '打开文件夹不能误触预览')
  await open(); await choose(2)
  assert.deepEqual(added, [['', [attachment]]], '菜单关闭后追加设备附件')
  await open(); await choose(3)
  assert.deepEqual(copies, ['/work/reports/report.pdf'])
  assert.equal(added.length, 1, '重开后复制不能再次添加附件')
  assert.equal(feedback.at(-1), language.t('files.pathCopied'))
  copyFails = true
  await open(); await choose(3)
  assert.equal(feedback.at(-1), language.t('files.reference.copyFailed'))
  await open()
  await React.act(async () => document.querySelector('[role="menu"]')!.dispatchEvent(new window.KeyboardEvent('keydown', { key: 'Escape', bubbles: true })))
  await dom.settle()
  assert.equal(items().length, 0)
  assert.equal(document.activeElement, trigger(), 'Escape 关闭后焦点回到三点按钮')

  const original = record.items[0]!
  record.items = [{ ...original, fileRef: undefined, target: 'reports/report.pdf' }]
  await render(); await open(); await choose(1)
  assert.deepEqual(reveals, ['/work/reports/report.pdf', '/work/reports/report.pdf'], '没有设备引用的本机文件也在系统中定位')
  assert.deepEqual(opened, [], '不跳转到应用内工作区')
  record.items = [original]
  transport = 'relay'
  await render(); await open()
  assert.equal(items()[0].getAttribute('aria-disabled'), 'true', '远程文件没有可打开的本机目录')
  assert.ok(!items().some(item => item.textContent === 'Open in default app'))
  await React.act(async () => trigger().click()); await dom.settle()
  transport = 'local'
  mismatch = true
  await render(); await open()
  assert.equal(items()[0].getAttribute('aria-disabled'), 'true', '设备不符时不能导航到本机目录')
  assert.ok(!items().some(item => item.textContent === 'Open in default app'))
  await React.act(async () => trigger().click()); await dom.settle()
  record.items = [{ id: 'url', title: '远程预览', target: 'http://localhost:3000', kind: 'url', index: 0, verifiedAt: 1, loopback: true }]
  mismatch = false
  transport = 'relay'
  await render()
  assert.equal(mount.querySelector<HTMLButtonElement>('.deliverable-link')!.disabled, true)
  await open()
  assert.equal(items()[0].getAttribute('aria-disabled'), 'true', '网址没有文件夹')
  await choose(1)
  copyFails = false
  await React.act(async () => { await language.changeLanguage('ar') })
  await open()
  assert.equal(items().at(-1)?.textContent, 'نسخ الرابط')
  await choose(items().length - 1)
  assert.equal(copies.at(-1), 'http://localhost:3000')
  assert.equal(feedback.at(-1), 'تم نسخ الرابط')
  assert.deepEqual(added.at(-1), ['http://localhost:3000', []], '网址作为文字添加，不伪造本机附件')
})

test('添加成果只合并草稿附件，去重且不自动发送', () => {
  const f = fixture(), sent: unknown[] = []
  const composer = f.mount('delivery-draft', { onSubmit: async (...values: unknown[]) => { sent.push(values) } })
  composer.text('已有要求')
  composer.inputs()
  composer.props.ref.current.insertMessage('', [attachment])
  composer.inputs()
  composer.props.ref.current.insertMessage('', [attachment])
  assert.equal(peekDraft('delivery-draft')!.text, '已有要求')
  assert.deepEqual(peekDraft('delivery-draft')!.files, [attachment])
  assert.deepEqual(sent, [])
})

test('成果附件遵守断线能力与目标模式的门禁，不覆盖草稿', () => {
  const f = fixture()
  f.uploads(false)
  const composer = f.mount('unavailable')
  composer.text('保留要求'); composer.inputs()
  composer.props.ref.current.insertMessage('', [attachment])
  assert.equal(composer.error(), ErrorCode.uploadsUnavailable)
  assert.deepEqual(peekDraft('unavailable')!.files, [])
  assert.equal(peekDraft('unavailable')!.text, '保留要求')
  f.uploads(true)
  const goal = f.mount('goal', { goalControl: { available: true } })
  goal.text('长期任务')
  goal.find('ComposerMenu')[0].props.goalControl.onSelect()
  goal.inputs()
  goal.props.ref.current.insertMessage('', [attachment])
  assert.equal(goal.error(), 'goal.noAttachments')
  assert.deepEqual(peekDraft('goal')!.files, [])
})
