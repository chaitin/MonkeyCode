/**
 * [INPUT]: 依赖真实目录弹窗和选择 hook、React DOM、账号及 ACP 替身。
 * [OUTPUT]: 验证 Windows 目录分页选择、取消、账号变化与原生路径隔离。
 * [POS]: 远程目录选择界面回归；选择结果直接交给调用方。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import * as React from 'react'
import { randomUUID } from 'node:crypto'
import type { DirectoryPage, DirectoryRequest, DeviceTarget } from '@monkeyai/protocol'
import { createMarkdownDom } from './helpers/markdown-dom.ts'
import { createSourceLoader, fakeTranslation } from './helpers/load-source.ts'

test('remote picker pages and returns a Windows path without opening the local picker; account change cancels it', async t => {
  const dom = createMarkdownDom()
  const globals = ['HTMLInputElement', 'HTMLButtonElement', 'HTMLDivElement', 'HTMLAnchorElement', 'SVGElement', 'Document', 'ShadowRoot']
  const previous = globals.map(name => Object.getOwnPropertyDescriptor(globalThis, name))
  globals.forEach(name => Object.defineProperty(globalThis, name, { configurable: true, value: (window as unknown as Record<string, unknown>)[name] }))
  const { createRoot } = await import('react-dom/client')
  const target: DeviceTarget = { serverId: randomUUID(), userId: randomUUID(), machineId: randomUUID(), transport: 'relay', name: 'Windows device' }
  const identity = { serverId: target.serverId, userId: target.userId, machineId: target.machineId }
  let accountId = 'account', nativeCalls = 0, waiting = false
  let deliver!: (page: DirectoryPage) => void
  const calls: DirectoryRequest[] = [], selected: (string | null)[] = []
  const page = (request: DirectoryRequest): DirectoryPage => ({
    target: identity, path: request.path ?? 'C:\\work', parent: 'C:\\', revision: 'r1', roots: [{ name: 'C:\\', path: 'C:\\' }],
    entries: request.path === 'C:\\work\\project' ? [] : [{ name: request.offset ? 'project' : 'first', path: request.offset ? 'C:\\work\\project' : 'C:\\work\\first' }],
    nextOffset: request.path === 'C:\\work\\project' || request.offset ? null : 10,
  })
  const agent = { request: async (_method: string, request: DirectoryRequest) => {
    calls.push(request)
    return waiting ? new Promise<DirectoryPage>(resolve => { deliver = resolve }) : page(request)
  } }
  const loader = createSourceLoader({
    'react-i18next': fakeTranslation(),
    '@hugeicons/react': { HugeiconsIcon: () => null },
    '@hugeicons/core-free-icons': {},
    '@/services/acp': { connect: async () => agent },
    '@/services/host': { host: { kind: 'electron', pickFolder: async () => { nativeCalls++; return '/controller/folder' } }, windowTarget: () => target },
    '@/entities/account/store': { useAuth: (select: (value: { account: { id: string } }) => unknown) => select({ account: { id: accountId } }) },
  })
  const { clientDirectories } = loader.load(loader.source('services/acp/directories.ts'))
  clientDirectories.attach(agent, { httpBase: 'https://relay.test', token: 'test', target }, { version: 1, maxPageEntries: 100 })
  const { useFolderPicker } = loader.load(loader.source('features/projects/useFolderPicker.tsx'))
  function Harness() {
    const picker = useFolderPicker()
    return React.createElement(React.Fragment, null, React.createElement('button', { disabled: !picker.available, onClick: () => { void picker.pick().then((path: string | null) => { selected.push(path) }) } }, 'open-picker'), picker.dialog)
  }
  const container = document.createElement('div')
  document.body.append(container)
  const root = createRoot(container)
  t.after(async () => {
    await React.act(async () => root.unmount())
    clientDirectories.detach()
    globals.forEach((name, index) => previous[index] ? Object.defineProperty(globalThis, name, previous[index]!) : Reflect.deleteProperty(globalThis, name))
    dom.close()
  })
  const render = () => React.act(async () => root.render(React.createElement(Harness)))
  const click = async (text: string) => {
    const button = Array.from(document.querySelectorAll<HTMLButtonElement>('button')).find(button => button.textContent === text)
    assert.ok(button, text)
    await React.act(async () => button.click())
    await dom.settle()
  }
  await render()
  await click('open-picker')
  assert.ok(document.querySelector('[role="dialog"]'))
  await click('projects.directoryPicker.next')
  assert.deepEqual(calls.at(-1), { path: 'C:\\work', offset: 10, revision: 'r1' })
  await click('project')
  await click('projects.directoryPicker.select')
  assert.deepEqual(selected, ['C:\\work\\project'])
  assert.equal(nativeCalls, 0)
  assert.equal(document.querySelector('[role="dialog"]'), null)
  waiting = true
  await click('open-picker')
  accountId = 'new-account'
  await render()
  assert.deepEqual(selected, ['C:\\work\\project', null])
  await React.act(async () => deliver(page({ path: 'C:\\old-account' })))
  assert.equal(document.querySelector('[role="dialog"]'), null)
  assert.equal(nativeCalls, 0)
})
