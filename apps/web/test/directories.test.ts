/**
 * [INPUT]: 依赖目录协调器、可信设备端点与可控 ACP 响应。
 * [OUTPUT]: 验证能力协商、跨设备拒绝、分页修订及迟到响应。
 * [POS]: 控制端目录协议回归；Windows 路径始终保留原值。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import type { ClientContext } from '@agentclientprotocol/sdk'
import type { DirectoryPage, DeviceTarget } from '@monkeyai/protocol'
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
