/**
 * [INPUT]: 依赖真实目录弹窗和选择 hook、React DOM、账号及 ACP 替身。
 * [OUTPUT]: 验证目录创建、读取失败重试、输入法取消保护、重复提交及账号变化隔离。
 * [POS]: 远程目录选择界面回归；选择结果直接交给调用方。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
import { test, type TestContext } from 'node:test'
import assert from 'node:assert/strict'
import * as React from 'react'
import { randomUUID } from 'node:crypto'
import type { DirectoryCreated, DirectoryCreateRequest, DirectoryPage, DirectoryRequest, DeviceTarget } from '@monkeyai/protocol'
import { createMarkdownDom } from './helpers/markdown-dom.ts'
import { createSourceLoader, fakeTranslation } from './helpers/load-source.ts'
import { UI_TEST_TIMEOUT } from './helpers/timeouts.ts'

async function fixture(t: TestContext, canCreate = false) {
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
  const creations: DirectoryCreateRequest[] = []
  const writes = { create: async (request: DirectoryCreateRequest): Promise<DirectoryCreated> => ({ target: identity, path: request.path + '\\' + request.name }) }
  const page = (request: DirectoryRequest): DirectoryPage => ({
    target: identity, path: request.path ?? 'C:\\work', parent: 'C:\\', revision: 'r1', roots: [{ name: 'C:\\', path: 'C:\\' }],
    entries: request.path === 'C:\\work\\project' ? [] : [{ name: request.offset ? 'project' : 'first', path: request.offset ? 'C:\\work\\project' : 'C:\\work\\first' }],
    nextOffset: request.path === 'C:\\work\\project' || request.offset ? null : 10,
  })
  const reads = { list: async (request: DirectoryRequest): Promise<DirectoryPage> => page(request) }
  const agent = { request: async (method: string, request: DirectoryRequest | DirectoryCreateRequest) => {
    if (method === '_monkeyai/directories/create') {
      creations.push(request as DirectoryCreateRequest)
      return writes.create(request as DirectoryCreateRequest)
    }
    assert.equal(method, '_monkeyai/directories/list')
    calls.push(request)
    return waiting ? new Promise<DirectoryPage>(resolve => { deliver = resolve }) : reads.list(request)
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
  clientDirectories.attach(agent, { httpBase: 'https://relay.test', token: 'test', target }, { version: 1, maxPageEntries: 100, canCreate })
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
  const button = (text: string) => {
    const found = Array.from(document.querySelectorAll<HTMLButtonElement>('button')).find(button => button.textContent === text)
    assert.ok(found, text)
    return found
  }
  const click = async (text: string) => {
    await React.act(async () => button(text).click())
    await dom.settle()
  }
  const input = (key: string) => {
    const found = document.querySelector<HTMLInputElement>(`input[aria-label="${key}"]`)
    assert.ok(found, key)
    return found
  }
  const fill = async (key: string, value: string) => {
    const field = input(key)
    await React.act(async () => {
      Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, 'value')!.set!.call(field, value)
      field.dispatchEvent(new window.Event('input', { bubbles: true }))
    })
  }
  await render()
  return { calls, selected, creations, writes, reads, page, identity, input, fill, button, click, nativeCalls: () => nativeCalls,
    wait: () => { waiting = true }, deliver: (page: DirectoryPage) => deliver(page),
    changeAccount: async () => { accountId = 'new-account'; await render() },
  }
}

test('remote picker pages and returns a Windows path without opening the local picker; account change cancels it', { timeout: UI_TEST_TIMEOUT }, async t => {
  const f = await fixture(t)
  const { click, calls, selected, page } = f
  await click('open-picker')
  assert.ok(document.querySelector('[role="dialog"]'))
  assert.ok(!document.body.textContent?.includes('projects.directoryPicker.newFolder'))
  await click('projects.directoryPicker.next')
  assert.deepEqual(calls.at(-1), { path: 'C:\\work', offset: 10, revision: 'r1' })
  await click('project')
  await click('projects.directoryPicker.select')
  assert.deepEqual(selected, ['C:\\work\\project'])
  assert.equal(f.nativeCalls(), 0)
  assert.equal(document.querySelector('[role="dialog"]'), null)
  f.wait()
  await click('open-picker')
  await f.changeAccount()
  assert.deepEqual(selected, ['C:\\work\\project', null])
  await React.act(async () => f.deliver(page({ path: 'C:\\old-account' })))
  assert.equal(document.querySelector('[role="dialog"]'), null)
  assert.equal(f.nativeCalls(), 0)
})

test('new folder submits once, enters the returned path and waits for explicit selection', { timeout: UI_TEST_TIMEOUT }, async t => {
  const f = await fixture(t, true)
  await f.click('open-picker')
  await f.click('projects.directoryPicker.newFolder')
  assert.equal(f.button('projects.directoryPicker.create').disabled, true)
  assert.equal(f.button('projects.directoryPicker.select').disabled, true)
  await f.fill('projects.directoryPicker.folderName', '新项目')
  let deliver!: (value: DirectoryCreated) => void
  f.writes.create = () => new Promise(resolve => { deliver = resolve })
  const form = f.input('projects.directoryPicker.folderName').closest('form')!
  await React.act(async () => {
    form.dispatchEvent(new window.Event('submit', { bubbles: true, cancelable: true }))
    form.dispatchEvent(new window.Event('submit', { bubbles: true, cancelable: true }))
  })
  assert.deepEqual(f.creations, [{ path: 'C:\\work', name: '新项目' }])
  assert.equal(f.button('projects.directoryPicker.creating').disabled, true)
  assert.equal(f.button('projects.directoryPicker.parent').disabled, true)
  assert.equal(f.button('projects.directoryPicker.refresh').disabled, true)
  await f.click('common.cancel')
  assert.ok(document.querySelector('[role="dialog"]'))
  await React.act(async () => deliver({ target: f.identity, path: 'C:\\work\\新项目' }))
  assert.deepEqual(f.calls.at(-1), { path: 'C:\\work\\新项目' })
  assert.equal(f.input('projects.folderPlaceholder').value, 'C:\\work\\新项目')
  assert.deepEqual(f.selected, [])
  await f.click('projects.directoryPicker.select')
  assert.deepEqual(f.selected, ['C:\\work\\新项目'])
  assert.equal(f.nativeCalls(), 0)
})

test('failed creation preserves the folder name and supports correction or cancellation', { timeout: UI_TEST_TIMEOUT }, async t => {
  const f = await fixture(t, true)
  await f.click('open-picker')
  await f.fill('projects.folderPlaceholder', 'C:\\unopened')
  assert.equal(f.button('projects.directoryPicker.newFolder').disabled, true)
  await f.fill('projects.folderPlaceholder', 'C:\\work')
  await f.click('projects.directoryPicker.newFolder')
  await f.fill('projects.directoryPicker.folderName', 'taken')
  for (const reason of ['directory_exists', 'directory_permission_denied']) {
    f.writes.create = async () => { throw { message: 'Invalid params', data: { reason } } }
    await f.click('projects.directoryPicker.create')
    assert.equal(f.input('projects.directoryPicker.folderName').value, 'taken')
    assert.match(document.querySelector('[role="alert"]')?.textContent ?? '', new RegExp(reason))
    assert.equal(f.input('projects.folderPlaceholder').value, 'C:\\work')
  }
  await f.click('common.cancel')
  assert.equal(document.querySelector('input[aria-label="projects.directoryPicker.folderName"]'), null)
  assert.ok(document.querySelector('[role="dialog"]'))
  assert.equal(document.activeElement, f.button('projects.directoryPicker.newFolder'))
  assert.equal(f.button('projects.directoryPicker.select').disabled, false)
  assert.equal(f.creations.length, 2)
  await f.click('projects.directoryPicker.newFolder')
  await f.fill('projects.directoryPicker.folderName', 'fixed')
  f.writes.create = async () => ({ target: f.identity, path: 'C:\\work\\fixed' })
  await f.click('projects.directoryPicker.create')
  assert.equal(f.input('projects.folderPlaceholder').value, 'C:\\work\\fixed')
})

test('account change discards a pending folder creation without browsing its result', { timeout: UI_TEST_TIMEOUT }, async t => {
  const f = await fixture(t, true)
  await f.click('open-picker')
  await f.click('projects.directoryPicker.newFolder')
  await f.fill('projects.directoryPicker.folderName', 'old-account')
  let deliver!: (value: DirectoryCreated) => void
  f.writes.create = () => new Promise(resolve => { deliver = resolve })
  await f.click('projects.directoryPicker.create')
  await f.changeAccount()
  assert.deepEqual(f.selected, [null])
  await React.act(async () => deliver({ target: f.identity, path: 'C:\\work\\old-account' }))
  assert.equal(f.calls.length, 1)
  assert.equal(document.querySelector('[role="dialog"]'), null)
})

test('refresh retries the newly created directory after its first read fails without creating it again', { timeout: UI_TEST_TIMEOUT }, async t => {
  const f = await fixture(t, true)
  const created = 'C:\\work\\new-folder'
  await f.click('open-picker')
  f.reads.list = async () => { throw new Error('directory_timeout') }
  await f.click('projects.directoryPicker.newFolder')
  await f.fill('projects.directoryPicker.folderName', 'new-folder')
  await f.click('projects.directoryPicker.create')
  assert.equal(f.input('projects.folderPlaceholder').value, created)
  assert.match(document.querySelector('[role="alert"]')?.textContent ?? '', /directory_timeout/)
  assert.equal(f.button('projects.directoryPicker.select').disabled, true)
  f.reads.list = async request => f.page(request)
  await f.click('projects.directoryPicker.refresh')
  assert.deepEqual(f.calls.at(-1), { path: created })
  assert.equal(f.input('projects.folderPlaceholder').value, created)
  assert.equal(document.querySelector('[role="alert"]'), null)
  assert.deepEqual(f.creations, [{ path: 'C:\\work', name: 'new-folder' }])
  await f.click('projects.directoryPicker.select')
  assert.deepEqual(f.selected, [created])
})

test('refresh retries Home after a failed navigation without using the previous directory', { timeout: UI_TEST_TIMEOUT }, async t => {
  const f = await fixture(t)
  await f.click('open-picker')
  await f.click('first')
  f.reads.list = async () => { throw new Error('directory_timeout') }
  await f.click('projects.directoryPicker.home')
  assert.ok(document.querySelector('[role="alert"]'))
  f.reads.list = async request => f.page(request)
  await f.click('projects.directoryPicker.refresh')
  assert.deepEqual(f.calls.at(-1), { path: undefined })
  assert.equal(f.input('projects.folderPlaceholder').value, 'C:\\work')
})

test('IME Escape keeps the folder draft while a normal Escape cancels only the creation form', { timeout: UI_TEST_TIMEOUT }, async t => {
  const f = await fixture(t, true)
  await f.click('open-picker')
  await f.click('projects.directoryPicker.newFolder')
  await f.fill('projects.directoryPicker.folderName', '保留的名称')
  for (const composition of [{ isComposing: true }, { keyCode: 229 }]) {
    const event = new window.KeyboardEvent('keydown', { key: 'Escape', code: 'Escape', bubbles: true, cancelable: true, ...composition })
    await React.act(async () => f.input('projects.directoryPicker.folderName').dispatchEvent(event))
    assert.equal(f.input('projects.directoryPicker.folderName').value, '保留的名称')
    assert.equal(event.defaultPrevented, false, 'IME keeps its native cancellation behavior')
    assert.deepEqual(f.selected, [])
  }
  await React.act(async () => f.input('projects.directoryPicker.folderName').dispatchEvent(new window.KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true })))
  assert.equal(document.querySelector('input[aria-label="projects.directoryPicker.folderName"]'), null)
  assert.ok(document.querySelector('[role="dialog"]'))
  assert.equal(document.activeElement, f.button('projects.directoryPicker.newFolder'))
  assert.deepEqual(f.selected, [])
  assert.deepEqual(f.creations, [])
})
