/**
 * [INPUT]: 依赖真实云电脑 hook、添加入口与管理视图，使用可控账号和控制面替身。
 * [OUTPUT]: 验证设备身份索引、删除隐藏、列表与记录分页、连接门禁、确认、原请求恢复和账号响应隔离。
 * [POS]: 云电脑设备页交互回归；替换弹窗原语，不绕过业务状态。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
import { after, test, type TestContext } from 'node:test'
import assert from 'node:assert/strict'
import * as React from 'react'
import { create } from 'zustand'
import type { CloudEnvironment, EnvironmentResult, EnvironmentPage, EnvironmentReceipt } from '@monkeyai/protocol'
import type { EnvironmentClient, NewEnvironmentChange, PendingEnvironmentChange } from '../src/services/environments/index.ts'
import type { CloudComputersState } from '../src/features/settings/useCloudComputers.ts'
import { createMarkdownDom } from './helpers/markdown-dom.ts'
import { createSourceLoader, fakeTranslation } from './helpers/load-source.ts'

const dom = createMarkdownDom()
const { createRoot } = await import('react-dom/client')
after(() => dom.close())
const e: CloudEnvironment = { id: 'env', user_id: 'a', name: '项目 A', machine_id: 'machine', generation: 3, observed_generation: 3, desired: 'running', phase: 'running', stale: false, runtime_ready: true, connectable: true, compute_reserved: true, storage_retained: true, workload_verified: false, reason: '', spec: { resource: { cpu_millis: 2000, memory_bytes: 4 * 1024 ** 3 } } }
const receipt = (environment = e): EnvironmentResult<EnvironmentReceipt> => ({ data: { environment, operation: { id: 'op', environment_id: environment.id, generation: environment.generation, desired: environment.desired, status: 'pending', reason: '', created_at: '2026-11-05T00:00:00Z', finished_at: null } } })

async function fixture(t: TestContext, options: { environment?: CloudEnvironment; items?: CloudEnvironment[]; pending?: PendingEnvironmentChange[]; machineIds?: string[] } = {}) {
  const account = create(() => ({ account: { id: 'a', user: { id: 'a', name: 'A' }, server: { url: 'https://server.test' } } }))
  const prepared: NewEnvironmentChange[] = [], sent: PendingEnvironmentChange[] = [], opened: string[] = []
  let listing: EnvironmentResult<EnvironmentPage<CloudEnvironment>> = { data: { items: options.items ?? [options.environment ?? e], page: 1, page_size: 20 } }
  let state!: CloudComputersState
  const client: EnvironmentClient = {
    machineIds: async () => ({ data: options.machineIds ?? [] }),
    list: async () => listing, get: async id => ({ data: listing.data?.items.find(item => item.id === id) ?? e }), operations: async () => ({ data: { items: [], page: 1, page_size: 20 } }),
    pending: async () => options.pending ?? [],
    prepare: async input => { prepared.push(input); return { key: 'key', scope: { serverUrl: 'https://server.test', userId: 'a' }, mutation: { ...input, request_key: 'original-key' }, attempted: false } },
    send: async record => { sent.push(record); return receipt() },
  }
  const Plain = ({ children }: React.PropsWithChildren) => React.createElement('div', null, children)
  const loader = createSourceLoader({
    'react-i18next': fakeTranslation(),
    '@hugeicons/react': { HugeiconsIcon: () => null }, '@hugeicons/core-free-icons': {},
    '@/entities/account/store': { useAuth: account }, '@/services/environments': { environmentClient: () => client },
    '@/services/host': { host: { devices: { open: async (id: string) => { opened.push(id) } } } },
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
    return React.createElement(React.Fragment, null, React.createElement(Add, { onRefresh: state.refresh, onCreateCloud: state.canChange ? () => setCreating(true) : undefined }), React.createElement(View, { state, creating, onCreatingChange: setCreating }))
  }
  function Wrapper() { const id = account(s => s.account.id); return React.createElement(Content, { key: id }) }
  const node = document.createElement('div'); document.body.append(node)
  const root = createRoot(node)
  await React.act(async () => root.render(React.createElement(Wrapper)))
  t.after(async () => { await React.act(async () => root.unmount()); node.remove() })
  const buttons = (key: string) => [...node.querySelectorAll('button')].filter(button => button.textContent === key)
  const click = async (key: string, last = false) => { const button = last ? buttons(key).at(-1) : buttons(key)[0]; assert.ok(button, `missing ${key}`); await React.act(async () => button.click()) }
  const refresh = async () => { await React.act(async () => state.refresh()) }
  return { node, buttons, click, refresh, state: () => state, account, client, prepared, sent, opened, listing: (value: typeof listing) => { listing = value } }
}

test('creation is offered only after the account API is available and uses the default configuration', async t => {
  const f = await fixture(t)
  await f.click('settings.devices.add')
  await f.click('settings.cloudComputers.create')
  const input = f.node.querySelector('input')!
  await React.act(async () => {
    Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, 'value')!.set!.call(input, '项目 B')
    input.dispatchEvent(new window.Event('input', { bubbles: true }))
  })
  await f.click('settings.cloudComputers.create', true)
  assert.deepEqual(f.prepared, [{ action: 'create', name: '项目 B' }])
  assert.equal(f.sent[0].mutation.request_key, 'original-key')
  assert.equal(f.node.querySelector('[role=dialog]'), null)
  f.listing({ data: null, error: { code: 'unsupported', uncertain: false } }); await f.refresh()
  await f.click('settings.devices.add')
  assert.equal(f.buttons('settings.cloudComputers.create').length, 0)
})

test('the cloud section offers creation without opening Add device', async t => {
  const f = await fixture(t)
  assert.equal(f.buttons('settings.cloudComputers.create').length, 1)
  await f.click('settings.cloudComputers.create')
  assert.ok(f.node.querySelector('[role=dialog] input'))
  assert.equal(f.prepared.length, 0)
})

test('confirmed deleted instances disappear while incomplete deletions remain visible', async t => {
  const deleted: CloudEnvironment = { ...e, id: 'deleted', name: '旧实例', desired: 'deleted', phase: 'deleted', compute_reserved: false, connectable: false, runtime_ready: false }
  const f = await fixture(t, { items: [e, deleted,
    { ...deleted, id: 'deleting', name: '正在删除', phase: 'deleting' },
    { ...deleted, id: 'failed', name: '删除失败', phase: 'failed' },
    { ...deleted, id: 'reserved', name: '尚未释放', compute_reserved: true },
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

test('a page containing only deleted instances still offers the next page', async t => {
  const f = await fixture(t, { items: Array.from({ length: 20 }, (_, index) => ({ ...e, id: `deleted-${index}`, desired: 'deleted', phase: 'deleted', compute_reserved: false, connectable: false, runtime_ready: false })) })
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

test('successful history does not imply a ready connection and an empty history page can go back', async t => {
  const f = await fixture(t, { environment: { ...e, connectable: false } })
  f.client.operations = async (_id, page = 1) => ({ data: { items: page === 1 ? Array.from({ length: 20 }, (_, index) => ({
    id: `op-${index}`, environment_id: e.id, generation: index + 1, desired: 'running' as const,
    status: 'succeeded' as const, reason: '', created_at: '2026-11-05T09:50:07.435969Z', finished_at: null,
  })) : [], page, page_size: 20 } })
  await f.click(e.name)
  const dialog = f.node.querySelector('[role=dialog]')!
  assert.match(dialog.textContent ?? '', /states.connecting/)
  assert.match(dialog.textContent ?? '', /operationStates.succeeded/)
  assert.equal(dialog.querySelectorAll('time').length, 20)
  assert.equal(f.buttons('settings.devices.openAction').length, 0)
  await f.click('settings.cloudComputers.next')
  assert.match(dialog.textContent ?? '', /historyEmpty/)
  assert.equal(f.buttons('settings.cloudComputers.previous')[0].disabled, false)
  assert.equal(f.buttons('settings.cloudComputers.next')[0].disabled, true)
  await f.click('settings.cloudComputers.previous')
  assert.equal(dialog.querySelectorAll('time').length, 20)
})

test('process running waits for readiness; read failures preserve the snapshot but disable opening', async t => {
  const f = await fixture(t, { environment: { ...e, connectable: false } })
  assert.equal(f.buttons('settings.devices.openAction').length, 0)
  assert.match(f.node.textContent ?? '', /states.connecting/)
  f.listing({ data: { items: [e], page: 1, page_size: 20 } }); await f.refresh()
  await f.click('settings.devices.openAction'); assert.deepEqual(f.opened, ['machine'])
  f.listing({ data: null, error: { code: 'unavailable', uncertain: false } }); await f.refresh()
  assert.match(f.node.textContent ?? '', /项目 A/)
  assert.equal(f.buttons('settings.devices.openAction')[0].disabled, true)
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

test('restored requests block new creation and retry the original request', async t => {
  const saved: PendingEnvironmentChange = { key: 'saved', scope: { serverUrl: 'https://server.test', userId: 'a' }, mutation: { action: 'stop', id: e.id, generation: 1, request_key: 'old-key' }, attempted: true }
  const f = await fixture(t, { pending: [saved] })
  assert.equal(f.state().canChange, false)
  assert.equal(f.buttons('settings.cloudComputers.create')[0].disabled, true)
  await f.click('settings.cloudComputers.recover')
  assert.deepEqual(f.sent, [saved])
  assert.equal(f.prepared.length, 0)
})

test('a definitive recovery conflict unlocks actions after refreshing the current generation', async t => {
  const saved: PendingEnvironmentChange = { key: 'saved', scope: { serverUrl: 'https://server.test', userId: 'a' }, mutation: { action: 'stop', id: e.id, generation: 1, request_key: 'old-key' }, attempted: true }
  const f = await fixture(t, { pending: [saved] })
  f.client.send = async () => ({ data: null, error: { code: 'generation_conflict', uncertain: false } })
  f.listing({ data: { items: [{ ...e, generation: 4 }], page: 1, page_size: 20 } })
  assert.equal(f.state().canChange, false)
  await f.click('settings.cloudComputers.recover')
  assert.deepEqual(f.state().pending, [])
  assert.equal(f.state().canChange, true)
  assert.equal(f.state().items[0].generation, 4)
  assert.equal(f.state().actionIssue?.code, 'generation_conflict')
  assert.equal(f.prepared.length, 0, 'a conflict must not trigger an automatic new mutation')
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
  await React.act(async () => { changing = f.state().change({ action: 'create', name: 'old account' }) })
  await React.act(async () => f.account.setState({ account: { id: 'b', user: { id: 'b', name: 'B' }, server: { url: 'https://other.test' } } }))
  await React.act(async () => {
    finish({ key: 'old', scope: { serverUrl: 'https://server.test', userId: 'a' }, mutation: { action: 'create', name: 'old account', request_key: 'old-key' }, attempted: false })
    await changing
  })
  assert.equal(f.sent.length, 0)
})
