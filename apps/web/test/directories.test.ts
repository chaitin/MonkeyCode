/**
 * [INPUT]: 依赖目录协调器、可信设备端点与可控 ACP 响应。
 * [OUTPUT]: 验证浏览和创建能力协商、跨设备拒绝、分页修订、迟到响应及失败不重放。
 * [POS]: 控制端目录协议回归；Windows 路径始终保留原值。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import type { ClientContext } from '@agentclientprotocol/sdk'
import type { DirectoryCreated, DirectoryPage, DeviceTarget } from '@monkeyai/protocol'
import { createSourceLoader } from './helpers/load-source.ts'

const target: DeviceTarget = { serverId: randomUUID(), userId: randomUUID(), machineId: randomUUID(), transport: 'relay', name: 'Win' }
const identity = { serverId: target.serverId, userId: target.userId, machineId: target.machineId }
const page: DirectoryPage = { target: identity, path: 'C:\\work', parent: 'C:\\', revision: 'revision', roots: [{ name: 'C:\\', path: 'C:\\' }], entries: [{ name: 'project', path: 'C:\\work\\project' }], nextOffset: null }

test('directory requests preserve target paths and reject responses from another device or revision', async () => {
  const loader = createSourceLoader({})
  const { ClientDirectories } = loader.load(loader.source('services/acp/directories.ts')) as typeof import('../src/services/acp/directories')
  const service = new ClientDirectories(), calls: unknown[] = []
  let response = page
  const agent = { request: async (method: string, request: unknown) => { calls.push([method, request]); return response } } as unknown as ClientContext
  service.attach(agent, { httpBase: 'https://relay.test', token: 'test', target }, { version: 1, maxPageEntries: 100 })
  assert.equal(service.getSnapshot(), true)
  const result = await service.list(agent, { path: 'C:\\work' })
  assert.equal(result.entries[0].path, 'C:\\work\\project')
  assert.deepEqual(calls, [['_monkeyai/directories/list', { path: 'C:\\work' }]])
  response = { ...page, target: { ...identity, machineId: randomUUID() } }
  await assert.rejects(service.list(agent), /device_target_changed/)
  response = { ...page, revision: 'new' }
  await assert.rejects(service.list(agent, { path: page.path, offset: 10, revision: page.revision }), /directory_changed/)
  response = { ...page, nextOffset: 10 }
  await assert.rejects(service.list(agent, { path: page.path, offset: 10, revision: page.revision }), /invalid_directory_response/)
})

test('directory browsing requires negotiation and a disconnected response cannot become current', async () => {
  const loader = createSourceLoader({})
  const { ClientDirectories } = loader.load(loader.source('services/acp/directories.ts')) as typeof import('../src/services/acp/directories')
  const service = new ClientDirectories()
  let deliver!: (value: DirectoryPage) => void
  let requested = false
  const agent = { request: async () => { requested = true; return new Promise<DirectoryPage>(resolve => { deliver = resolve }) } } as unknown as ClientContext
  const endpoint = { httpBase: 'https://relay.test', token: 'test', target }
  service.attach(agent, endpoint, undefined)
  await assert.rejects(service.list(agent), /directories_unavailable/)
  assert.equal(requested, false)
  service.attach(agent, endpoint, { version: 1, maxPageEntries: 100 })
  const pending = service.list(agent)
  const rejected = assert.rejects(pending, /device_target_changed/)
  service.detach()
  deliver(page)
  await rejected
  assert.equal(service.getSnapshot(), false)
})

test('folder creation requires explicit support and preserves target paths without retrying failures', async () => {
  const loader = createSourceLoader({})
  const { ClientDirectories } = loader.load(loader.source('services/acp/directories.ts')) as typeof import('../src/services/acp/directories')
  const service = new ClientDirectories(), calls: unknown[] = []
  const request = { path: 'C:\\work', name: '新项目' }
  const created: DirectoryCreated = { target: identity, path: 'C:\\work\\新项目' }
  let response: unknown = created
  let failure: Error | undefined
  const agent = { request: async (method: string, params: unknown) => {
    calls.push([method, params])
    if (failure) throw failure
    return response
  } } as unknown as ClientContext
  const endpoint = { httpBase: 'https://relay.test', token: 'test', target }
  for (const support of [undefined, { version: 1, maxPageEntries: 100 }, { version: 1, maxPageEntries: 100, canCreate: 'true' }, { version: 2, maxPageEntries: 100, canCreate: true }]) {
    service.attach(agent, endpoint, support)
    assert.equal(service.getCreateSnapshot(), false)
    await assert.rejects(service.create(agent, request), /directories_unavailable/)
  }
  assert.equal(calls.length, 0)
  service.attach(agent, endpoint, { version: 1, maxPageEntries: 100, canCreate: true })
  assert.equal(service.getCreateSnapshot(), true)
  assert.deepEqual(await service.create(agent, request), created)
  assert.deepEqual(calls, [['_monkeyai/directories/create', request]])
  await assert.rejects(service.create({} as ClientContext, request), /device_target_changed/)
  response = { ...created, target: { ...identity, machineId: randomUUID() } }
  await assert.rejects(service.create(agent, request), /device_target_changed/)
  for (const path of ['relative', '', 'C:\\bad\npath']) {
    response = { ...created, path }
    await assert.rejects(service.create(agent, request), /invalid_directory_response/)
  }
  failure = new Error('directory_exists')
  const count = calls.length
  await assert.rejects(service.create(agent, request), /directory_exists/)
  assert.equal(calls.length, count + 1)
})

test('creation discards a late response after reconnecting even to the same device', async () => {
  const loader = createSourceLoader({})
  const { ClientDirectories } = loader.load(loader.source('services/acp/directories.ts')) as typeof import('../src/services/acp/directories')
  const service = new ClientDirectories()
  let deliver!: (value: DirectoryCreated) => void
  const agent = { request: async () => new Promise<DirectoryCreated>(resolve => { deliver = resolve }) } as unknown as ClientContext
  const endpoint = { httpBase: 'https://relay.test', token: 'test', target }
  const support = { version: 1, maxPageEntries: 100, canCreate: true }
  service.attach(agent, endpoint, support)
  const pending = service.create(agent, { path: page.path, name: 'new' })
  const rejected = assert.rejects(pending, /device_target_changed/)
  service.attach(agent, endpoint, support)
  deliver({ target: identity, path: 'C:\\work\\new' })
  await rejected
})
