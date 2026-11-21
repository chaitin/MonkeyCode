/**
 * [INPUT]: 依赖真实云电脑 hook、添加入口与管理视图，使用可控账号和控制面替身。
 * [OUTPUT]: 验证镜像预选、配置被拒后的目录刷新、旧申请恢复与另建、规格估价、设备身份和账号隔离。检查积分精度、历史分组与停机升级流程。
 * [POS]: 云电脑设备页交互回归；替换弹窗原语，不绕过业务状态。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
import { after, test, type TestContext } from 'node:test'
import assert from 'node:assert/strict'
import * as React from 'react'
import { create } from 'zustand'
import { ENVIRONMENT_POLL_MS, type CloudEnvironment, type EnvironmentResult, type EnvironmentPage, type EnvironmentReceipt } from '@monkeyai/protocol'
import type { EnvironmentClient, NewEnvironmentChange, PendingEnvironmentChange } from '../src/services/environments/index.ts'
import type { CloudComputersState } from '../src/features/settings/useCloudComputers.ts'
import { createMarkdownDom } from './helpers/markdown-dom.ts'
import { createSourceLoader, fakeTranslation } from './helpers/load-source.ts'

const dom = createMarkdownDom()
const { createRoot } = await import('react-dom/client')
after(() => dom.close())
const spec = { id: '11111111-1111-4111-8111-111111111111', version: 2, cpu_millis: 2000, memory_bytes: 4 * 1024 ** 3 }
const e: CloudEnvironment = { id: 'env', user_id: 'a', name: '项目 A', machine_id: 'machine', generation: 3, observed_generation: 3, desired: 'running', phase: 'running', stale: false, runtime_ready: true, connectable: true, storage_retained: true, workload_verified: false, reason: '', spec: { resource: { cpu_millis: 2000, memory_bytes: 4 * 1024 ** 3 } } }
const receipt = (environment = e): EnvironmentResult<EnvironmentReceipt> => ({ data: { environment, operation: { id: 'op', environment_id: environment.id, generation: environment.generation, desired: environment.desired, status: 'pending', reason: '', created_at: '2026-11-05T00:00:00Z', finished_at: null } } })

async function fixture(t: TestContext, options: { environment?: CloudEnvironment; items?: CloudEnvironment[]; machineIds?: string[]; indexWait?: Promise<void>; specs?: typeof spec[]; runtime?: EnvironmentClient['runtime'] } = {}) {
  const account = create(() => ({ account: { id: 'a', user: { id: 'a', name: 'A' }, server: { url: 'https://server.test' } } }))
  const prepared: NewEnvironmentChange[] = [], sent: PendingEnvironmentChange[] = [], opened: string[] = []
  let listing: EnvironmentResult<EnvironmentPage<CloudEnvironment>> = { data: { items: options.items ?? [options.environment ?? e], page: 1, page_size: 20 } }
  const listReads: [number, number][] = []
  let state!: CloudComputersState
  const client: EnvironmentClient = {
    images: async () => ({ data: null }),
    specifications: async () => ({ data: { revision: 5, items: options.specs ?? [spec] } }),
    hosts: async () => ({ data: [{ id: 'host', name: 'host', available: true, architecture: 'amd64', billing: { cpu_credits_per_core_hour: '100', memory_credits_per_gib_hour: '50' } }] }),
    runtime: options.runtime ?? (async () => ({ data: { current_version: '1.0.0', latest_version: '1.1.0', update_available: true, can_update: false } })),
    machineIds: async (_signal, firstPage) => {
      const result = await firstPage
      await options.indexWait
      return result.error ? result : { data: options.machineIds ?? result.data.items.flatMap(item => item.machine_id ? [item.machine_id] : []) }
    },
    list: async (page, size = 20) => { listReads.push([page, size]); return listing },
    get: async id => ({ data: listing.data?.items.find(item => item.id === id) ?? e }), operations: async () => ({ data: { items: [], page: 1, page_size: 20 } }),
    prepare: async input => { prepared.push(input); return { key: 'key', scope: { serverUrl: 'https://server.test', userId: 'a' }, mutation: { ...input, request_key: 'original-key' }, attempted: false } },
    send: async record => { sent.push(record); return receipt() },
  }
  const Plain = ({ children }: React.PropsWithChildren) => React.createElement('div', null, children)
  const devices = { open: async (id: string) => { opened.push(id) } }
  const loader = createSourceLoader({
    'react-i18next': fakeTranslation(),
    '@hugeicons/react': { HugeiconsIcon: () => null }, '@hugeicons/core-free-icons': {},
    '@/entities/account/store': { useAuth: account }, '@/services/environments': { environmentClient: () => client },
    '@/services/host': { host: { devices } },
    '../ResourceEditor': { ResourceActions: Plain },
    '@monkeyai/ui/components/button': { Button: ({ children, variant: _variant, size: _size, ...props }: React.ButtonHTMLAttributes<HTMLButtonElement> & { variant?: string; size?: string }) => React.createElement('button', props, children) },
    '@monkeyai/ui/components/input': { Input: (props: React.InputHTMLAttributes<HTMLInputElement>) => React.createElement('input', props) },
    '@monkeyai/ui/components/spinner': { Spinner: () => null },
    '@monkeyai/ui/components/dropdown-menu': { DropdownMenuItem: (props: React.ButtonHTMLAttributes<HTMLButtonElement>) => React.createElement('button', props) },
    '@monkeyai/ui/components/dialog': { Dialog: ({ open, children }: React.PropsWithChildren<{ open: boolean }>) => open ? React.createElement('div', { role: 'dialog' }, children) : null, DialogContent: Plain, DialogHeader: Plain, DialogFooter: Plain, DialogTitle: Plain, DialogDescription: Plain },
  })
  const View = loader.load(loader.source('pages/settings/sections/CloudComputersSection.tsx')).CloudComputersSection
  const Add = loader.load(loader.source('pages/settings/sections/AddDeviceDialog.tsx')).AddDeviceDialog
  const useCloudComputers = loader.load(loader.source('features/settings/useCloudComputers.ts')).useCloudComputers as (enabled: boolean, refreshKey: number) => CloudComputersState
  function Content() {
    state = useCloudComputers(true, 0)
    const [creating, setCreating] = React.useState(false)
    return React.createElement(React.Fragment, null, React.createElement(Add, { onRefresh: state.refresh, onCreateCloud: state.canCreate ? () => setCreating(true) : undefined }), React.createElement(View, { state, creating, onCreatingChange: setCreating }))
  }
  function Wrapper() { const id = account(s => s.account.id); return React.createElement(Content, { key: id }) }
  const node = document.createElement('div'); document.body.append(node)
  const root = createRoot(node)
  await React.act(async () => root.render(React.createElement(Wrapper)))
  t.after(async () => { await React.act(async () => root.unmount()); node.remove() })
  const buttons = (key: string) => [...node.querySelectorAll('button')].filter(button => button.textContent === key)
  const click = async (key: string, last = false) => { const button = last ? buttons(key).at(-1) : buttons(key)[0]; assert.ok(button, `missing ${key}`); await React.act(async () => button.click()) }
  const refresh = async () => { await React.act(async () => state.refresh()) }
  return { node, buttons, click, refresh, listReads, state: () => state, account, client, prepared, sent, devices, opened, listing: (value: typeof listing) => { listing = value } }
}

test('creation is offered only after the account API is available and requires an explicit specification version', async t => {
  const f = await fixture(t)
  await f.click('settings.devices.add')
  await f.click('settings.cloudComputers.create')
  const input = f.node.querySelector('input')!
  await React.act(async () => {
    Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, 'value')!.set!.call(input, '项目 B')
    input.dispatchEvent(new window.Event('input', { bubbles: true }))
  })
  assert.equal(f.buttons('settings.cloudComputers.create').at(-1)!.disabled, true)
  const [config, host] = f.node.querySelectorAll<HTMLButtonElement>('form [role=combobox]')
  assert.equal(config.textContent, 'settings.cloudComputers.chooseSpec')
  assert.equal(host.textContent, 'settings.cloudComputers.autoHost')
  await React.act(async () => config.dispatchEvent(new window.KeyboardEvent('keydown', { key: 'ArrowDown', bubbles: true })))
  const option = document.querySelector<HTMLElement>('[role=option]')!
  assert.match(option.textContent ?? '', /resources cpu=2 memory=4/)
  await React.act(async () => option.click())
  assert.match(f.node.querySelector('form [role=status]')?.textContent ?? '', /settings\.cloudComputers\.estimate credits=400/)
  f.client.send = async () => ({ data: null, error: { code: 'specification_changed', uncertain: false } })
  await f.click('settings.cloudComputers.create', true)
  assert.equal(input.value, '项目 B')
  assert.equal(config.textContent, 'settings.cloudComputers.chooseSpec')
  assert.equal(f.buttons('settings.cloudComputers.create').at(-1)!.disabled, true)
  assert.equal(f.prepared.length, 1)
  await React.act(async () => config.dispatchEvent(new window.KeyboardEvent('keydown', { key: 'ArrowDown', bubbles: true })))
  await React.act(async () => document.querySelector<HTMLElement>('[role=option]')!.click())
  f.client.send = async record => { f.sent.push(record); return receipt() }
  await f.click('settings.cloudComputers.create', true)
  assert.equal(f.prepared.length, 2)
  assert.deepEqual(f.prepared[1], { action: 'create', name: '项目 B', specification_id: spec.id, specification_version: 2 })
  assert.equal(f.sent[0].mutation.request_key, 'original-key')
  assert.equal(f.node.querySelector('[role=dialog]'), null)
  f.listing({ data: null, error: { code: 'unsupported', uncertain: false } }); await f.refresh()
  await f.click('settings.devices.add')
  assert.equal(f.buttons('settings.cloudComputers.create').length, 0)
})

test('direct creation shows host availability and lets the user choose a host', async t => {
  const f = await fixture(t)
  const pricing = { enabled: true, cpu_credits_per_core_hour: '100', memory_credits_per_gib_hour: '50' }
  f.client.hosts = async () => ({ data: [
    { id: 'unavailable', name: 'Offline', available: false, architecture: 'amd64', billing: pricing },
    { id: 'available', name: 'Build', available: true, architecture: 'arm64', billing: pricing },
  ] })
  assert.equal(f.buttons('settings.cloudComputers.create').length, 1)
  await f.click('settings.cloudComputers.create')
  const host = f.node.querySelectorAll<HTMLButtonElement>('form [role=combobox]')[1]
  await React.act(async () => host.dispatchEvent(new window.KeyboardEvent('keydown', { key: 'ArrowDown', bubbles: true })))
  const [automatic, offline, build] = document.querySelectorAll<HTMLElement>('[role=option]')
  assert.equal(automatic.getAttribute('aria-selected'), 'true')
  assert.equal(offline.getAttribute('aria-disabled'), 'true')
  await React.act(async () => {
    build.dispatchEvent(new window.MouseEvent('pointerdown', { bubbles: true, button: 0 }))
    build.click()
  })
  assert.equal(host.textContent, 'Build · arm64')
  assert.equal(f.prepared.length, 0)
})

test('a failed host read identifies the host list and sends no creation request', async t => {
  const f = await fixture(t)
  f.client.hosts = async () => ({ data: null, error: { code: 'invalid_environment_response', uncertain: false } })
  await f.click('settings.cloudComputers.create')
  const form = f.node.querySelector('form')!
  assert.match(form.querySelector('[role=alert]')?.textContent ?? '', /^settings\.cloudComputers\.errors\.hosts_load_failed\b/)
  assert.equal(form.querySelector<HTMLButtonElement>('button[type=submit]')?.disabled, true)
  assert.equal(f.prepared.length, 0)
})

async function chooseOption(field: HTMLElement, index: number) {
  await React.act(async () => field.dispatchEvent(new window.KeyboardEvent('keydown', { key: 'ArrowDown', bubbles: true })))
  const option = document.querySelectorAll<HTMLElement>('[role=option]')[index]
  assert.ok(option)
  await React.act(async () => {
    option.dispatchEvent(new window.MouseEvent('pointerdown', { bubbles: true, button: 0 }))
    option.click()
  })
}

async function fillCreateForm(node: HTMLElement) {
  const input = node.querySelector('form input')!
  await React.act(async () => {
    Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, 'value')!.set!.call(input, '开发')
    input.dispatchEvent(new window.Event('input', { bubbles: true }))
  })
  await chooseOption(node.querySelector<HTMLElement>('form [role=combobox]')!, 0)
  return node.querySelector<HTMLButtonElement>('form button[type=submit]')!
}

const amdImage = { id: '33333333-3333-4333-8333-333333333333', display_name: 'Linux', is_default: false, architectures: ['amd64'] }
const armImage = { ...amdImage, id: '44444444-4444-4444-8444-444444444444', display_name: 'Arm', is_default: true, architectures: ['arm64'] }

test('create sends the selected image ID, requires reselection after removal and accepts a host change after an architecture mismatch', async t => {
  const f = await fixture(t)
  let reads = 0
  f.client.images = async () => ({ data: ++reads === 1 ? [amdImage, armImage] : [amdImage] })
  f.client.send = async () => ({ data: null, error: { code: 'image_unavailable', uncertain: false } })
  await f.click('settings.cloudComputers.create')
  const submit = await fillCreateForm(f.node)
  const [, image, host] = f.node.querySelectorAll<HTMLElement>('form [role=combobox]')
  assert.match(image.textContent ?? '', /Arm/)
  await chooseOption(host, 1)
  assert.equal(submit.disabled, true)
  assert.match(f.node.querySelector('form [role=alert]')!.textContent!, /image_architecture_mismatch/)
  await chooseOption(host, 0)
  await React.act(async () => submit.click())
  assert.deepEqual(f.prepared[0], { action: 'create', name: '开发', specification_id: spec.id, specification_version: 2, image_id: armImage.id })
  assert.equal(reads, 2)
  const refreshed = f.node.querySelectorAll<HTMLElement>('form [role=combobox]')[1]
  assert.equal(refreshed.textContent, 'settings.cloudComputers.chooseImage')
  assert.equal(submit.disabled, true)
  await chooseOption(refreshed, 0)
  f.client.send = async () => ({ data: null, error: { code: 'image_architecture_mismatch', uncertain: false } })
  await React.act(async () => submit.click())
  assert.deepEqual(f.prepared[1], { ...f.prepared[0], image_id: amdImage.id })
  assert.equal(f.node.querySelectorAll<HTMLElement>('form [role=combobox]')[1].textContent, amdImage.display_name)
  assert.equal(submit.disabled, true)
  await chooseOption(host, 1)
  assert.equal(submit.disabled, false)
  assert.equal(f.node.querySelector('form [role=alert]'), null)
  f.client.send = async () => receipt()
  await React.act(async () => submit.click())
  assert.deepEqual(f.prepared[2], { ...f.prepared[1], host_id: 'host' })
})

test('a pending, failed or empty image catalog blocks creation; retry keeps the form and preselects the sole image', async t => {
  const f = await fixture(t)
  let resolve!: (result: Awaited<ReturnType<EnvironmentClient['images']>>) => void
  f.client.images = () => new Promise(done => { resolve = done })
  await f.click('settings.cloudComputers.create')
  const submit = await fillCreateForm(f.node)
  assert.equal(submit.disabled, true)
  await React.act(async () => resolve({ data: null, error: { code: 'permission_denied', uncertain: false } }))
  assert.match(f.node.querySelector('form [role=alert]')!.textContent!, /permission_denied/)
  assert.equal(submit.disabled, true)
  f.client.images = async () => ({ data: [] })
  await f.click('settings.cloudComputers.reloadImages')
  assert.match(f.node.querySelector('form [role=alert]')!.textContent!, /no_images/)
  assert.equal(submit.disabled, true)
  f.client.images = async () => ({ data: [amdImage] })
  await f.click('settings.cloudComputers.reloadImages')
  assert.equal(submit.disabled, false)
  await React.act(async () => submit.click())
  assert.deepEqual(f.prepared[0], { action: 'create', name: '开发', specification_id: spec.id, specification_version: 2, image_id: amdImage.id })
})

test('multiple images without a default require an explicit choice', async t => {
  const f = await fixture(t)
  f.client.images = async () => ({ data: [amdImage, { ...armImage, is_default: false }] })
  await f.click('settings.cloudComputers.create')
  const submit = await fillCreateForm(f.node)
  assert.equal(submit.disabled, true)
  await chooseOption(f.node.querySelectorAll<HTMLElement>('form [role=combobox]')[1], 0)
  assert.equal(submit.disabled, false)
})

test('configuration errors recheck the submitted ID across a default change and removal', async t => {
  const f = await fixture(t)
  let catalog = [armImage, amdImage]
  let reads = 0
  f.client.images = async () => { reads++; return { data: catalog } }
  f.client.send = async () => ({ data: null, error: { code: 'configuration_unavailable', uncertain: false } })
  await f.click('settings.cloudComputers.create')
  const submit = await fillCreateForm(f.node)
  catalog = [{ ...armImage, is_default: false }, { ...amdImage, is_default: true }]
  await React.act(async () => submit.click())
  const image = () => f.node.querySelectorAll<HTMLElement>('form [role=combobox]')[1]
  assert.equal(image().textContent, armImage.display_name)
  assert.match(f.node.querySelector('form [role=alert]')!.textContent!, /configuration_unavailable/)
  catalog = [{ ...armImage, id: '55555555-5555-4555-8555-555555555555', architectures: [] }, amdImage]
  await React.act(async () => submit.click())
  assert.equal(reads, 3)
  assert.equal(image().textContent, 'settings.cloudComputers.chooseImage')
  assert.match(f.node.querySelector('form [role=alert]')!.textContent!, /image_unavailable/)
  assert.equal(submit.disabled, true)
  await chooseOption(image(), 0)
  assert.equal(image().textContent, amdImage.display_name)
})

for (const decision of ['recoverCreate', 'createSeparate']) test('unconfirmed default-image request: ' + decision, async t => {
  const f = await fixture(t)
  const old: PendingEnvironmentChange = { key: 'old', scope: { serverUrl: 'https://server.test', userId: 'a' }, attempted: true,
    mutation: { action: 'create', name: '开发', specification_id: spec.id, specification_version: spec.version, request_key: 'old' } }
  const prepare = f.client.prepare
  f.client.prepare = (input, separate) => separate ? prepare(input) : Promise.resolve(old)
  f.client.images = async () => ({ data: [armImage] })
  await f.click('settings.cloudComputers.create')
  const submit = await fillCreateForm(f.node)
  await React.act(async () => submit.click())
  assert.equal(f.sent.length, 0)
  await f.click('settings.cloudComputers.' + decision)
  assert.equal(f.sent.length, 1)
  assert.deepEqual(f.sent[0].mutation, decision === 'recoverCreate' ? old.mutation : { ...old.mutation, request_key: 'original-key', image_id: armImage.id })
})

test('a free computer still shows its historical charges', async t => {
  const f = await fixture(t, { environment: { ...e, billing: { state: 'free', hourly_credits: '0', settled_credits: '1000.000001' } } })
  await f.click(e.name)
  const detail = f.node.querySelector('[role=dialog]')!
  assert.match(detail.textContent ?? '', /billingStates\.free/)
  const values = [...detail.querySelectorAll('dl dt')].map(label => [label.textContent, label.nextElementSibling?.textContent])
  assert.ok(values.some(([label, value]) => label?.endsWith('hourlyRate') && value?.endsWith('credits=0')))
  assert.ok(values.some(([label, value]) => label?.endsWith('settledTotal') && value?.endsWith('credits=1,000.000001')))
})

test('starting a priced computer shows its hourly price without a billing switch', async t => {
  const f = await fixture(t, { environment: { ...e, desired: 'stopped', phase: 'stopped', connectable: false, runtime_ready: false, billing: { state: 'stopped', hourly_credits: '400', settled_credits: '200' } } })
  await f.click('settings.cloudComputers.actions.start')
  assert.match(f.node.querySelector('[role=dialog]')?.textContent ?? '', /hourly credits=400/)
})

test('confirmed deleted instances disappear while incomplete deletions remain visible', async t => {
  const deleted: CloudEnvironment = { ...e, id: 'deleted', name: '旧实例', desired: 'deleted', phase: 'deleted', connectable: false, runtime_ready: false }
  const f = await fixture(t, { items: [e, deleted,
    { ...deleted, id: 'deleting', name: '正在删除', phase: 'deleting' },
    { ...deleted, id: 'failed', name: '删除失败', phase: 'failed' },
    { ...deleted, id: 'different-target', name: '目标未删除', desired: 'stopped' },
    { ...deleted, id: 'outdated', name: '旧观察', observed_generation: 2 },
  ] })
  const active = f.node.querySelector('[data-cloud-list=active]')!
  assert.equal(active.querySelectorAll('[data-cloud-row]').length, 5)
  assert.equal(active.querySelector('[data-cloud-row=deleted]'), null)
  assert.equal(f.node.querySelector('[data-cloud-row=deleted]'), null)
  assert.equal(f.node.querySelector('details'), null)
  assert.doesNotMatch(f.node.textContent ?? '', /旧实例/)
  assert.equal(f.prepared.length, 0)
})

test('opening reads the first batch once and displays only the first twenty computers', async t => {
  const items = Array.from({ length: 36 }, (_, i) => ({ ...e, id: String(i), machine_id: 'machine-' + i }))
  let finishIndex!: () => void
  const indexWait = new Promise<void>(resolve => { finishIndex = resolve })
  const f = await fixture(t, { items, indexWait })
  assert.equal(f.state().machinesLoading, true)
  assert.deepEqual(f.listReads, [[1, 100]])
  assert.equal(f.node.querySelectorAll('[data-cloud-row]').length, 20)
  await React.act(async () => finishIndex())
  assert.equal(f.state().machinesLoading, false)
  assert.equal(f.state().machineIds.size, 36)
  await f.click('settings.cloudComputers.next')
  assert.deepEqual(f.listReads, [[1, 100], [2, 20]])
})

test('a page containing only deleted instances still offers the next page', async t => {
  const f = await fixture(t, { items: Array.from({ length: 20 }, (_, index) => ({ ...e, id: `deleted-${index}`, desired: 'deleted', phase: 'deleted', connectable: false, runtime_ready: false })) })
  assert.equal(f.node.querySelector('[data-cloud-list=active]'), null)
  assert.match(f.node.textContent ?? '', /pageEmpty/)
  assert.equal(f.buttons('settings.cloudComputers.next')[0].disabled, false)
  await f.click('settings.cloudComputers.next')
  assert.equal(f.state().page, 2)
})

test('cloud device identities include unvisited pages and survive pagination and read failures', async t => {
  const f = await fixture(t, { machineIds: ['machine', 'unvisited-machine', 'deleted-machine'] })
  assert.equal(f.state().machineIds.has('unvisited-machine'), true)
  assert.equal(f.state().machineIds.has('deleted-machine'), true)
  f.listing({ data: { items: [{ ...e, id: 'second', machine_id: 'new-machine' }], page: 2, page_size: 20 } })
  await React.act(async () => f.state().setPage(2))
  assert.deepEqual([...f.state().machineIds].sort(), ['deleted-machine', 'machine', 'new-machine', 'unvisited-machine'])
  f.listing({ data: null, error: { code: 'unavailable', uncertain: false } }); await f.refresh()
  assert.equal(f.state().machineIds.has('machine'), true)
  f.client.machineIds = async () => ({ data: [] })
  f.listing({ data: { items: [], page: 1, page_size: 20 } })
  await React.act(async () => f.account.setState({ account: { id: 'b', user: { id: 'b', name: 'B' }, server: { url: 'https://other.test' } } }))
  assert.equal(f.state().machineIds.size, 0)
})

test('details show the current operation independently of successful history and paginate back', async t => {
  const f = await fixture(t, { environment: { ...e, desired: 'stopped', generation: 4, connectable: false } })
  f.client.operations = async (_id, page = 1) => ({ data: { items: page === 1 ? Array.from({ length: 20 }, (_, index) => ({
    id: `op-${index}`, environment_id: e.id, generation: index + 1, desired: 'running' as const,
    status: 'succeeded' as const, reason: '', created_at: index < 2 ? '2026-11-05T09:50:07.435969Z' : '2026-11-04T09:50:07.435969Z', finished_at: null,
  })) : [], page, page_size: 20 } })
  assert.doesNotMatch(f.node.querySelector('[data-cloud-list]')!.textContent ?? '', /cloudComputers\.resources/)
  await f.click(e.name)
  const dialog = f.node.querySelector('[role=dialog]')!
  assert.match(dialog.textContent ?? '', /cloudComputers\.resources cpu=2 memory=4/)
  assert.match(dialog.textContent ?? '', /states\.stopping/)
  assert.match(dialog.textContent ?? '', /operationStates.succeeded/)
  assert.equal(dialog.querySelectorAll('time').length, 20)
  const days = [...dialog.querySelectorAll('h4')].map(heading => heading.textContent)
  assert.equal(days.length, 2)
  assert.notEqual(days[0], days[1])
  const firstTime = dialog.querySelector('time')!
  assert.equal(firstTime.dateTime, '2026-11-05T09:50:07.435969Z')
  assert.equal(firstTime.getAttribute('aria-label'), days[0] + ' ' + firstTime.textContent)
  assert.equal(f.buttons('settings.devices.openAction').length, 0)
  await f.click('settings.cloudComputers.next')
  assert.match(dialog.textContent ?? '', /historyEmpty/)
  assert.equal(f.buttons('settings.cloudComputers.previous')[0].disabled, false)
  assert.equal(f.buttons('settings.cloudComputers.next')[0].disabled, true)
  await f.click('settings.cloudComputers.previous')
  assert.equal(dialog.querySelectorAll('time').length, 20)
})

test('an expired running report still opens the bound device through the host', async t => {
  const f = await fixture(t, { environment: { ...e, stale: true, connectable: false, runtime_ready: false } })
  await f.click('settings.devices.openAction')
  assert.deepEqual(f.opened, [e.machine_id])
  await f.click(e.name)
  assert.match(f.node.querySelector('[role=dialog]')?.textContent ?? '', /states\.running/)
})

test('a running computer gains the Open action when its device ID arrives', async t => {
  const f = await fixture(t, { environment: { ...e, machine_id: null, connectable: false, runtime_ready: false } })
  assert.equal(f.node.querySelector('[data-cloud-status=running]')?.textContent, 'settings.cloudComputers.states.running')
  assert.equal(f.buttons('settings.devices.openAction').length, 0)
  f.listing({ data: { items: [e], page: 1, page_size: 20 } }); await f.refresh()
  assert.equal(f.buttons('settings.devices.openAction')[0]?.disabled, false)
})

test('a fresh running report can open without readiness flags; a list failure disables the cached action', async t => {
  const f = await fixture(t, { environment: { ...e, stale: false, connectable: false, runtime_ready: false } })
  await f.click('settings.devices.openAction'); assert.deepEqual(f.opened, ['machine'])
  f.listing({ data: null, error: { code: 'unavailable', uncertain: false } }); await f.refresh()
  assert.match(f.node.textContent ?? '', /项目 A/)
  assert.equal(f.buttons('settings.devices.openAction')[0].disabled, true)
})

test('a rejected device open can be retried when the host comes back online', async t => {
  const f = await fixture(t, { environment: { ...e, stale: true, connectable: false, runtime_ready: false } })
  t.mock.method(f.devices, 'open', async () => { throw new Error('device_offline') }, { times: 1 })
  await f.click('settings.devices.openAction')
  assert.equal(f.node.querySelector('[role=alert]')?.textContent, 'settings.cloudComputers.openFailed')
  assert.deepEqual(f.opened, [])
  await f.click('settings.devices.openAction')
  assert.equal(f.node.querySelector('[role=alert]'), null)
  assert.deepEqual(f.opened, [e.machine_id])
})

test('stop and delete require separate confirmations and preserve the observed generation', async t => {
  const f = await fixture(t)
  for (const action of ['stop', 'delete'] as const) {
    const before = f.prepared.length
    await f.click(`settings.cloudComputers.actions.${action}`)
    assert.match(f.node.querySelector('[role=dialog]')?.textContent ?? '', new RegExp(`${action}Hint`))
    assert.equal(f.prepared.length, before)
    await f.click(`settings.cloudComputers.actions.${action}`, true)
    assert.deepEqual(f.prepared.at(-1), { action, id: e.id, generation: 3 })
  }
})

test('a lost creation receipt never locks a stopped computer returned by the server', async t => {
  const stopped: CloudEnvironment = { ...e, name: '1111', desired: 'stopped', phase: 'stopped', connectable: false }
  const f = await fixture(t, { environment: stopped })
  f.client.send = async record => {
    f.sent.push(record)
    return { data: null, error: { code: 'unavailable', uncertain: true } }
  }
  await React.act(async () => { await f.state().change({ action: 'create', name: stopped.name, specification_id: spec.id, specification_version: 2 }) })
  assert.equal(f.prepared.length, 1)
  assert.equal(f.sent.length, 2)
  assert.deepEqual(f.sent[0], f.sent[1])
  assert.equal(f.buttons('settings.cloudComputers.recover').length, 0)
  assert.equal(f.buttons('settings.cloudComputers.create')[0].disabled, false)
  assert.equal(f.buttons('settings.cloudComputers.actions.start')[0].disabled, false)
  await f.click('settings.cloudComputers.actions.start')
  assert.match(f.node.querySelector('[role=dialog]')?.textContent ?? '', /startHint/)
  f.client.send = async () => receipt()
  await f.click('settings.cloudComputers.actions.start', true)
  assert.deepEqual(f.prepared.at(-1), { action: 'start', id: e.id, generation: 3 })
})

test('a definitive conflict refreshes the server generation without resubmitting', async t => {
  const f = await fixture(t)
  f.client.send = async () => ({ data: null, error: { code: 'generation_conflict', uncertain: false } })
  f.listing({ data: { items: [{ ...e, generation: 4 }], page: 1, page_size: 20 } })
  await React.act(async () => { await f.state().change({ action: 'stop', id: e.id, generation: 3 }) })
  assert.equal(f.state().canChange, true)
  assert.equal(f.state().items[0].generation, 4)
  assert.equal(f.state().actionIssue?.code, 'generation_conflict')
  assert.equal(f.prepared.length, 1)
})

test('late list responses cannot enter a different account', async t => {
  const f = await fixture(t)
  let finish!: (value: EnvironmentResult<EnvironmentPage<CloudEnvironment>>) => void
  f.client.list = () => new Promise(resolve => { finish = resolve })
  await f.refresh()
  f.client.list = async () => ({ data: { items: [], page: 1, page_size: 20 } })
  await React.act(async () => f.account.setState({ account: { id: 'b', user: { id: 'b', name: 'B' }, server: { url: 'https://other.test' } } }))
  await React.act(async () => finish({ data: { items: [{ ...e, name: 'OLD ACCOUNT' }], page: 1, page_size: 20 } }))
  assert.doesNotMatch(f.node.textContent ?? '', /OLD ACCOUNT/)
})

test('starting a computer updates its row on the current page without moving it before its neighbors', async t => {
  const stopped = { ...e, id: 'second', desired: 'stopped' as const, phase: 'stopped' as const, connectable: false }
  const items = [e, stopped]
  const f = await fixture(t, { items })
  f.listing({ data: { items, page: 2, page_size: 20 } })
  await React.act(async () => f.state().setPage(2))
  f.client.send = async () => receipt({ ...e, id: stopped.id, generation: 4 })
  f.client.list = () => new Promise(() => {})
  await React.act(async () => { await f.state().change({ action: 'start', id: stopped.id, generation: 3 }) })
  assert.equal(f.state().page, 2)
  assert.deepEqual(f.state().items.map(item => [item.id, item.generation]), [[e.id, 3], [stopped.id, 4]])
})

test('a list sent before a mutation cannot overwrite the accepted target', async t => {
  const f = await fixture(t)
  let oldList!: (value: EnvironmentResult<EnvironmentPage<CloudEnvironment>>) => void
  f.client.list = () => new Promise(resolve => { oldList = resolve })
  await f.refresh()
  // 后续刷新保持在途，确保断言不能靠新列表纠正旧列表污染。
  f.client.list = () => new Promise(() => {})
  const stopped = { ...e, generation: 4, desired: 'stopped' as const, connectable: false }
  f.client.send = async () => receipt(stopped)
  await React.act(async () => { await f.state().change({ action: 'stop', id: e.id, generation: 3 }) })
  await React.act(async () => oldList({ data: { items: [e], page: 1, page_size: 20 } }))
  assert.equal(f.state().items[0].generation, 4)
  assert.equal(f.state().items[0].desired, 'stopped')
  assert.equal(f.buttons('settings.devices.openAction').length, 0)
})

test('switching accounts during request persistence prevents sending from the old view', async t => {
  const f = await fixture(t)
  let finish!: (record: PendingEnvironmentChange) => void
  f.client.prepare = () => new Promise(resolve => { finish = resolve })
  let changing!: Promise<boolean>
  await React.act(async () => { changing = f.state().change({ action: 'create', name: 'old account', specification_id: spec.id, specification_version: 2 }) })
  await React.act(async () => f.account.setState({ account: { id: 'b', user: { id: 'b', name: 'B' }, server: { url: 'https://other.test' } } }))
  await React.act(async () => {
    finish({ key: 'old', scope: { serverUrl: 'https://server.test', userId: 'a' }, mutation: { action: 'create', name: 'old account', request_key: 'old-key' }, attempted: false })
    await changing
  })
  assert.equal(f.sent.length, 0)
})

test('an empty specification catalog disables creation while existing computers remain manageable', async t => {
  const f = await fixture(t, { specs: [] })
  assert.equal(f.state().canCreate, false)
  assert.equal(f.state().canChange, true)
  assert.match(f.node.textContent ?? '', /empty_catalog/)
  assert.equal(f.buttons('settings.cloudComputers.create')[0].disabled, true)
  assert.equal(f.buttons('settings.cloudComputers.actions.stop')[0].disabled, false)
})

test('a changed specification reloads the catalog without automatically retrying', async t => {
  const f = await fixture(t)
  f.client.specifications = async () => ({ data: { revision: 6, items: [{ ...spec, version: 3 }] } })
  f.client.send = async () => ({ data: null, error: { code: 'specification_changed', uncertain: false } })
  await React.act(async () => { await f.state().change({ action: 'create', name: 'A', specification_id: spec.id, specification_version: 2 }) })
  assert.equal(f.state().specifications[0].version, 3)
  assert.equal(f.prepared.length, 1)
})

test('a list update badge opens the selected runtime panel and clears after its installed version changes', async t => {
  t.mock.timers.enable({ apis: ['setTimeout'] })
  const installed = { ...e, runtime_version: '1.0.0' }
  const items: CloudEnvironment[] = [
    installed, { ...installed, id: 'current' }, { ...installed, id: 'pending' },
    { ...installed, id: 'gone', desired: 'deleted' }, { ...e, id: 'unknown' },
  ]
  const reads: string[] = []
  let upgraded = false
  const f = await fixture(t, { items, runtime: async id => {
    reads.push(id)
    return { data: { current_version: upgraded ? '1.1.0' : '1.0.0', latest_version: '1.1.0', update_available: id !== 'current' && !upgraded,
      can_update: false, operation: id === 'pending' ? receipt().data!.operation : undefined } }
  } })
  const badge = 'settings.cloudComputers.hasUpdate'
  assert.deepEqual(reads, [e.id, 'current', 'pending'])
  assert.equal(f.buttons(badge).length, 1)
  assert.equal(f.buttons(badge)[0].closest('li')?.dataset.cloudRow, e.id)
  await React.act(async () => t.mock.timers.tick(ENVIRONMENT_POLL_MS))
  assert.equal(reads.length, 3)
  await f.click(badge)
  assert.match(f.node.querySelector('[role=dialog]')!.textContent!, /latest version=1.1.0/)
  assert.deepEqual(f.prepared, [])
  upgraded = true
  f.listing({ data: { items: [{ ...installed, runtime_version: '1.1.0' }], page: 1, page_size: 20 } })
  await React.act(async () => t.mock.timers.tick(ENVIRONMENT_POLL_MS))
  assert.equal(f.buttons(badge).length, 0)
})

test('a fresh runtime response updates the list badge before its five-minute cache expires', async t => {
  const installed = { ...e, runtime_version: '1.0.0' }
  const f = await fixture(t, { environment: installed })
  const badge = 'settings.cloudComputers.hasUpdate'
  assert.equal(f.buttons(badge).length, 1)
  f.client.runtime = async () => ({ data: { current_version: '1.0.0', latest_version: '1.0.0', update_available: false, can_update: false } })
  await f.click(badge)
  assert.match(f.node.querySelector('[role=dialog]')!.textContent!, /runtimeCurrent/)
  assert.equal(f.buttons(badge).length, 0)
})

test('a failed pending upgrade becomes available to retry on the next list poll', async t => {
  t.mock.timers.enable({ apis: ['setTimeout', 'Date'], now: Date.now() })
  const operation = receipt().data!.operation
  const f = await fixture(t, { environment: { ...e, runtime_version: '1.0.0' }, runtime: async () => ({
    data: { current_version: '1.0.0', latest_version: '1.1.0', update_available: true, can_update: false, operation },
  }) })
  assert.equal(f.buttons('settings.cloudComputers.hasUpdate').length, 0)
  operation.status = 'failed'
  await React.act(async () => t.mock.timers.tick(ENVIRONMENT_POLL_MS))
  assert.equal(f.buttons('settings.cloudComputers.hasUpdate').length, 1)
})

test('a late background version check cannot restore a badge cleared by the selected panel', async t => {
  const installed = { ...e, runtime_version: '1.0.0' }
  let finish!: (result: Awaited<ReturnType<EnvironmentClient['runtime']>>) => void
  const f = await fixture(t, { environment: installed, runtime: () => new Promise(resolve => { finish = resolve }) })
  const release = { current_version: '1.0.0', latest_version: '1.0.0', update_available: false, can_update: false }
  f.client.runtime = async () => ({ data: release })
  await f.click('settings.cloudComputers.actions.upgrade')
  assert.match(f.node.querySelector('[role=dialog]')!.textContent!, /runtimeCurrent/)
  await React.act(async () => finish({ data: { ...release, latest_version: '1.1.0', update_available: true } }))
  assert.equal(f.buttons('settings.cloudComputers.hasUpdate').length, 0)
})

for (const switchTo of ['page', 'account']) {
  test(`a late version check is ignored after switching ${switchTo}`, async t => {
    const installed = { ...e, runtime_version: '1.0.0' }
    let finish!: (result: Awaited<ReturnType<EnvironmentClient['runtime']>>) => void
    const f = await fixture(t, { environment: installed, runtime: () => new Promise(resolve => { finish = resolve }) })
    const release = { current_version: '1.0.0', latest_version: '1.0.0', update_available: false, can_update: false }
    f.client.runtime = async () => ({ data: release })
    await React.act(async () => {
      if (switchTo === 'page') f.state().setPage(2)
      else f.account.setState({ account: { id: 'b', user: { id: 'b', name: 'B' }, server: { url: 'https://other.test' } } })
    })
    await React.act(async () => finish({ data: { ...release, latest_version: '1.1.0', update_available: true } }))
    assert.equal(f.buttons('settings.cloudComputers.hasUpdate').length, 0)
  })
}

test('the version icon opens the runtime panel before submitting the displayed release and generation', async t => {
  const f = await fixture(t, { environment: { ...e, desired: 'stopped', phase: 'stopped', connectable: false } })
  f.client.runtime = async () => ({ data: { current_version: '1.0.0', latest_version: '1.1.0', update_available: true, can_update: true } })
  await f.click(e.name)
  const details = f.node.querySelector('[role=dialog]')!
  const icon = details.querySelector<HTMLButtonElement>('dd button[aria-label="settings.cloudComputers.upgradeTarget version=1.1.0"]')
  assert.ok(icon)
  assert.equal(icon.closest('dd')?.textContent, '1.0.0')
  assert.doesNotMatch(details.textContent!, /1\.1\.0|upgradeStopHint/)
  await React.act(async () => icon.click())
  assert.deepEqual(f.prepared, [])
  await f.click('settings.cloudComputers.upgradeTarget version=1.1.0')
  assert.deepEqual(f.prepared, [{ action: 'upgrade', id: e.id, generation: 3, version: '1.1.0' }])
})

test('details show the update icon only for a confirmed release without an upgrade in progress', async t => {
  t.mock.timers.enable({ apis: ['setTimeout'] })
  const f = await fixture(t, { environment: { ...e, runtime_version: '1.0.0' } })
  const version = { current_version: '1.0.0', latest_version: '1.1.0', update_available: true, can_update: false }
  await f.click(e.name)
  const icon = () => f.node.querySelector('[role=dialog] dd button')
  assert.ok(icon())
  const pending = receipt().data!.operation
  for (const state of [
    { ...version, operation: { ...pending, kind: 'runtime_upgrade', target_version: '1.1.0' } },
    { ...version, latest_version: '' },
    { ...version, update_available: false },
  ]) {
    f.client.runtime = async () => ({ data: state })
    await React.act(async () => t.mock.timers.tick(ENVIRONMENT_POLL_MS))
    assert.equal(icon(), null)
  }
  f.client.runtime = async () => ({ data: null, error: { code: 'unsupported', uncertain: false } })
  await React.act(async () => t.mock.timers.tick(ENVIRONMENT_POLL_MS))
  assert.equal(icon(), null)
  assert.match(f.node.querySelector('[role=dialog]')!.textContent!, /1\.0\.0/)
})

test('the runtime menu reads only the selected computer and explains why an update is blocked', async t => {
  const f = await fixture(t, { items: [e, { ...e, id: 'other', name: '项目 B' }] })
  const history = t.mock.method(f.client, 'operations')
  const info = t.mock.method(f.client, 'runtime', async () => ({ data: {
    current_version: '1.0.0', latest_version: '1.1.0', update_available: true, can_update: false, reason: '请先停止环境并等待宿主确认',
  } }))
  await f.refresh()
  assert.equal(info.mock.callCount(), 0)
  await f.click('settings.cloudComputers.actions.upgrade', true)
  const dialog = f.node.querySelector('[role=dialog]')!
  assert.deepEqual(info.mock.calls.map(call => call.arguments), [['other']])
  assert.equal(history.mock.callCount(), 0)
  assert.match(dialog.textContent!, /项目 B/)
  assert.match(dialog.textContent!, /runtimeVersion version=1.0.0/)
  assert.match(dialog.textContent!, /latest version=1.1.0/)
  assert.match(dialog.textContent!, /upgradeStopHint/)
  assert.doesNotMatch(dialog.textContent!, /宿主确认/)
  assert.ok(f.buttons('settings.cloudComputers.stopComputer')[0])
  assert.equal(f.buttons('settings.cloudComputers.upgradeTarget version=1.1.0').length, 0)
  assert.deepEqual(f.prepared, [])
})

test('stopping from the update dialog returns to the same version check and waits for a confirmed stop', async t => {
  t.mock.timers.enable({ apis: ['setTimeout'] })
  const target = { ...e, id: 'other', name: '项目 B', generation: 7, observed_generation: 7 }
  const f = await fixture(t, { items: [e, target] })
  const click = (key: string) => f.click('settings.cloudComputers.' + key, true)
  await click('actions.upgrade')
  await click('stopComputer')
  const dialog = () => f.node.querySelector('[role=dialog]')!
  assert.match(dialog().textContent!, /stopHint/)
  await click('close')
  assert.match(dialog().textContent!, /项目 B/)
  assert.deepEqual(f.prepared, [])

  await click('stopComputer')
  const stopping = { ...target, generation: 8, desired: 'stopped' as const }
  f.client.send = async () => {
    f.listing({ data: { items: [e, stopping], page: 1, page_size: 20 } })
    return receipt(stopping)
  }
  await click('actions.stop')
  assert.deepEqual(f.prepared, [{ action: 'stop', id: target.id, generation: 7 }])
  assert.match(dialog().textContent!, /项目 B.*states.stopping/)
  assert.doesNotMatch(dialog().textContent!, /stopComputer|upgradeStopHint|upgradeTarget/)

  const stopped = { ...stopping, phase: 'stopped' as const, observed_generation: 8 }
  f.client.get = async () => ({ data: stopped })
  f.client.runtime = async () => ({ data: { current_version: '1.0.0', latest_version: '1.1.0', update_available: true, can_update: true } })
  await React.act(async () => t.mock.timers.tick(ENVIRONMENT_POLL_MS))
  assert.match(dialog().textContent!, /states.stopped/)
  assert.equal(f.prepared.length, 1)
  await click('upgradeTarget version=1.1.0')
  assert.deepEqual(f.prepared[1], { action: 'upgrade', id: target.id, generation: 8, version: '1.1.0' })
})

test('a rejected stop rechecks the selected computer before a manual retry', async t => {
  const f = await fixture(t)
  await f.click('settings.cloudComputers.actions.upgrade')
  await f.click('settings.cloudComputers.stopComputer')
  f.client.send = async () => {
    f.client.get = async () => ({ data: { ...e, generation: 6, observed_generation: 6 } })
    return { data: null, error: { code: 'generation_conflict', uncertain: false } }
  }
  await f.click('settings.cloudComputers.actions.stop', true)
  assert.match(f.node.querySelector('[role=dialog] [role=alert]')!.textContent!, /generation_conflict/)
  assert.equal(f.prepared.length, 1)
  await f.click('settings.cloudComputers.stopComputer')
  await f.click('settings.cloudComputers.actions.stop', true)
  assert.deepEqual(f.prepared[1], { action: 'stop', id: e.id, generation: 6 })
})

test('an unrelated update restriction on a running computer does not offer to stop it', async t => {
  const f = await fixture(t)
  f.client.runtime = async () => ({ data: {
    current_version: '1.0.0', latest_version: '1.1.0', update_available: true, can_update: false, reason: '环境尚不支持保留容器更新 runtime',
  } })
  await f.click('settings.cloudComputers.actions.upgrade')
  const dialog = f.node.querySelector('[role=dialog]')!
  assert.match(dialog.textContent!, /errors\.runtime_update_unsupported/)
  assert.doesNotMatch(dialog.textContent!, /保留容器更新 runtime/)
  assert.doesNotMatch(dialog.textContent!, /stopComputer|upgradeStopHint/)
})

test('a release and consistent runtime and lifecycle reads are required before offering a stop', async t => {
  t.mock.timers.enable({ apis: ['setTimeout'] })
  const f = await fixture(t)
  const release = { current_version: '1.0.0', latest_version: '1.1.0', update_available: true, can_update: true }
  f.client.runtime = async () => ({ data: release })
  await f.click('settings.cloudComputers.actions.upgrade')
  const dialog = f.node.querySelector('[role=dialog]')!
  assert.doesNotMatch(dialog.textContent!, /stopComputer|upgradeStopHint|upgradeTarget/)

  f.client.runtime = async () => ({ data: { ...release, latest_version: '', can_update: false } })
  await React.act(async () => t.mock.timers.tick(ENVIRONMENT_POLL_MS))
  assert.doesNotMatch(dialog.textContent!, /stopComputer|upgradeStopHint|upgradeTarget/)

  f.client.runtime = async () => ({ data: { ...release, can_update: false } })
  await React.act(async () => t.mock.timers.tick(ENVIRONMENT_POLL_MS))
  assert.match(dialog.textContent!, /stopComputer/)
  assert.deepEqual(f.prepared, [])
})

test('the runtime menu follows an accepted upgrade to completion without starting the computer', async t => {
  t.mock.timers.enable({ apis: ['setTimeout'] })
  const stopped: CloudEnvironment = { ...e, desired: 'stopped', phase: 'stopped', generation: 5, observed_generation: 5 }
  const f = await fixture(t, { environment: { ...stopped, generation: 3, observed_generation: 3 } })
  f.client.get = async () => ({ data: stopped })
  const release = { current_version: '1.0.0', latest_version: '1.1.0', update_available: true, can_update: true }
  f.client.runtime = async () => ({ data: release })
  await f.click('settings.cloudComputers.actions.upgrade')
  assert.deepEqual(f.prepared, [])
  const accepted = receipt({ ...stopped, generation: 6 }).data!
  accepted.operation = { ...accepted.operation, kind: 'runtime_upgrade', generation: 6, target_version: release.latest_version }
  f.client.send = async () => {
    f.client.get = async () => ({ data: accepted.environment })
    f.client.runtime = async () => ({ data: { ...release, can_update: false, operation: accepted.operation } })
    return { data: accepted }
  }
  await f.click('settings.cloudComputers.upgradeTarget version=1.1.0')
  assert.deepEqual(f.prepared, [{ action: 'upgrade', id: e.id, generation: 5, version: '1.1.0' }])
  assert.match(f.node.querySelector('[role=dialog] [role=status]')!.textContent!, /operationStates.pending/)
  assert.equal(f.buttons('settings.cloudComputers.upgradeTarget version=1.1.0').length, 0)
  f.client.get = async () => ({ data: { ...accepted.environment, observed_generation: 6 } })
  f.client.runtime = async () => ({ data: { ...release, current_version: '1.1.0', update_available: false, operation: { ...accepted.operation, status: 'succeeded' } } })
  await React.act(async () => t.mock.timers.tick(ENVIRONMENT_POLL_MS))
  const dialog = f.node.querySelector('[role=dialog]')!
  assert.match(dialog.textContent!, /operationStates.succeeded/)
  assert.match(dialog.textContent!, /runtimeVersion version=1.1.0/)
  assert.match(dialog.textContent!, /states.stopped/)
  assert.equal(f.prepared.length, 1)
})

test('the runtime menu reports a missing version API and preserves a known version', async t => {
  t.mock.timers.enable({ apis: ['setTimeout'] })
  const f = await fixture(t, { environment: { ...e, runtime_version: '1.0.0' } })
  const info = t.mock.method(f.client, 'runtime', async () => ({ data: null, error: { code: 'unsupported', uncertain: false } }))
  await f.click('settings.cloudComputers.actions.upgrade')
  const dialog = f.node.querySelector('[role=dialog]')!
  assert.match(dialog.textContent!, /runtimeVersion version=1.0.0/)
  assert.match(dialog.textContent!, /runtime_update_unsupported/)
  assert.equal(dialog.querySelector('button'), null)
  assert.deepEqual(f.prepared, [])
  await React.act(async () => t.mock.timers.tick(ENVIRONMENT_POLL_MS))
  assert.equal(info.mock.callCount(), 1)
})

test('a running computer ahead of the server release has no update or stop prompt', async t => {
  const f = await fixture(t)
  f.client.runtime = async () => ({ data: {
    current_version: '1.2.0', latest_version: '1.1.0', update_available: false, can_update: false, reason: '请先停止环境并等待宿主确认',
  } })
  await f.click('settings.cloudComputers.actions.upgrade')
  const dialog = f.node.querySelector('[role=dialog]')!
  assert.match(dialog.textContent!, /runtimeVersion version=1\.2\.0/)
  assert.match(dialog.textContent!, /noNewerRuntime/)
  assert.doesNotMatch(dialog.textContent!, /请先停止|upgradeStopHint|latest version=1\.1\.0/)
  assert.deepEqual(f.prepared, [])
})
