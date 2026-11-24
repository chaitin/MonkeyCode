/**
 * [INPUT]: 依赖真实设计调用层、连接协商和图片上传转换器。
 * [OUTPUT]: 验证完整协商、进度隔离、连接代次、补读失败保留回执、未知结果不重放和二进制图片分块。
 * [POS]: 远程设计客户端回归；服务端权限和隧道字节由 Go 用例验证。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
import test from 'node:test'
import assert from 'node:assert/strict'
import { CAPABILITY_INVOKE_METHOD, CAPABILITY_WRITE_MAX_BYTES, DESIGN_COMMAND_PROGRESS } from '@monkeyai/protocol'
import { createSourceLoader } from './helpers/load-source.ts'
import { uploadDesignImages } from '../src/services/design/upload-images.ts'
import type { ClientOperation } from '../src/services/acp/operation-storage.ts'

test('remote design uses runtime MCP negotiation without relay extensions, and requires every permission', () => {
  const loader = createSourceLoader({ '@/services/host': { host: {} } })
  const { clientCapabilityWrites: writes } = loader.load(loader.source('services/acp/capability-writes.ts'))
  const agent = {}, support = { version: 2, maxBytes: CAPABILITY_WRITE_MAX_BYTES }
  const operations = { version: 1, methods: [CAPABILITY_INVOKE_METHOD] }
  const endpoint = { httpBase: 'https://relay.test/proxy/', token: 'ticket', target: { transport: 'relay' }, scopes: ['session:read', 'session:control', 'files:read', 'files:write'] }
  writes.attach(agent, endpoint, support, operations)
  assert.equal(writes.available(), false, '通用写协议不能代替设备上的设计服务')
  writes.attach(agent, endpoint, support, operations, { servers: ['monkeyai-design'] })
  assert.equal(writes.catalogAvailable(), false, '旧只读接口不接受无会话的目录请求')
  writes.attach(agent, endpoint, support, operations, { servers: ['monkeyai-design', 'monkeyai-design-write'], remoteTools: {} })
  assert.equal(writes.catalogAvailable(), false, '未声明远程策略的服务只在本机可用')
  const design = { id: 'design', servers: ['monkeyai-design','monkeyai-design-write'], state: 'ready', available: false, reason: 'engine_not_started' }
  writes.update({ revision: 2, capabilities: [design] })
  assert.equal(writes.available(), true, '首次设计可按需启动引擎')
  writes.update({ revision: 2, capabilities: [{ ...design, remoteTools: { 'monkeyai-design': ['design_catalog', 'canvas_create_image'] } }] })
  assert.equal(writes.supportsTool('canvas_create_image'), true)
  assert.equal(writes.supportsTool('canvas_import_audio'), false)
  assert.equal(writes.imageOnly(), true)
  assert.equal(writes.catalogAvailable(), true)
  writes.update({ revision: 3, capabilities: [] })
  writes.update({ revision: 2, capabilities: [design] })
  assert.equal(writes.catalogAvailable(), false)
  assert.equal(writes.available(), false, '迟到快照不能复活已退出的提供方')
  writes.update({ revision: 4, capabilities: [{ ...design, reason: 'capability_unresponsive' }] })
  assert.equal(writes.available(), false)
  writes.update({ revision: 5, capabilities: [{ ...design, available: true, reason: undefined }] })
  assert.equal(writes.available(), true, '保持连接的页面在重注册通知后恢复写入')
  writes.attach(agent, endpoint, support, operations, { servers: ['monkeyai-design','monkeyai-design-write'] })
  assert.equal(writes.available(), true)
  writes.attach(agent, endpoint, { ...support, version: 1 }, operations, { servers: ['monkeyai-design','monkeyai-design-write'] })
  assert.equal(writes.available(), false)
  for (const missing of endpoint.scopes) {
    writes.attach(agent, { ...endpoint, scopes: endpoint.scopes.filter(scope => scope !== missing) }, support, operations, { servers: ['monkeyai-design','monkeyai-design-write'] })
    assert.equal(writes.available(), false)
    assert.equal(writes.catalogAvailable(), missing === 'session:control' || missing === 'files:write')
    assert.equal(writes.reason(), 'permissions')
  }
  writes.attach(agent, endpoint, undefined, operations, { servers: ['monkeyai-design','monkeyai-design-write'] })
  assert.equal(writes.available(), false)
  for (const unsupported of [undefined, { version: 2, methods: operations.methods }, { version: 1, methods: [] }, { version: 1, methods: [1, CAPABILITY_INVOKE_METHOD] }]) {
    writes.attach(agent, endpoint, support, unsupported)
    assert.equal(writes.available(), false)
  }
  writes.attach(agent, endpoint, support, operations, { servers: ['monkeyai-design','monkeyai-design-write'] })
  writes.detach()
  assert.equal(writes.available(), false)
  assert.equal(writes.supported(), true, 'disconnect keeps the design view while writes remain disabled')
})

test('remote canvas mutation carries the observed revision and consumes its receipt after reading the snapshot', async () => {
  const calls: string[] = [], writes: Record<string, unknown>[] = []
  let revision = 7, fail = false
  const loader = createSourceLoader({
    '@/services/host': { host: {}, windowTarget: () => ({ transport: 'relay' }) },
    '@/services/acp': { connect: async () => ({}) },
    '@/services/acp/capability-writes': { clientCapabilityWrites: { available: () => true, supportsTool: () => true, catalogAvailable: () => true, subscribe: () => () => {} } },
    '@/services/acp/operations': {
      requestWithRecovery: async (_agent: unknown, method: string, params: Record<string, unknown>) => {
        assert.equal(method, CAPABILITY_INVOKE_METHOD)
        calls.push('write'); writes.push(params)
        if (fail) throw new Error('outcome_unknown')
        revision++
        return { sessionId: 's', server: 'monkeyai-design', tool: 'canvas_apply', value: { canvas: true, revision, value: { nodeId: 'node' } } }
      }, acknowledgeOperation: async () => { calls.push('ack') },
    },
    '@/services/capabilities': { callCapability: async (_server: string, tool: string) => { assert.equal(tool, 'canvas_get'); calls.push('read'); return { document: { id: 'canvas', revision, nodes: [] } } }, onCapabilityNotification: () => () => {} },
  })
  const { designCall } = loader.load(loader.source('services/design/index.ts'))
  const result = await designCall('canvas_apply', { sessionId: 's', operation: { type: 'node.move', nodeId: 'node', x: 1, y: 2 } })
  assert.deepEqual(calls, ['read', 'write', 'read', 'ack'])
  assert.equal(writes[0].expectedRevision, 7)
  assert.equal((writes[0].arguments as any).sessionId, undefined)
  assert.equal(result.document.revision, 8)
  assert.equal(result.nodeId, 'node')
  fail = true
  calls.length = 0
  await assert.rejects(designCall('canvas_apply', { sessionId: 's', operation: {} }), /outcome_unknown/)
  assert.deepEqual(calls, ['write'])
})

test('large image payloads use completed upload slots and small command references', async () => {
  const bytes = Buffer.alloc(700_000, 17)
  const result = await uploadDesignImages({ files: [{ name: 'picture.png', dataUrl: 'data:image/png;base64,' + bytes.toString('base64') }] }, async (blob, format) => {
    assert.equal(format, 'png')
    assert.deepEqual(Buffer.from(await blob.arrayBuffer()), bytes)
    return 'slot'
  })
  assert.deepEqual(result, { files: [{ name: 'picture.png', imageUploadId: 'slot' }] })
})

test('a completed command keeps its recovery receipt when the canvas read fails, so another click cannot submit it again', async t => {
  const records = new Map<string, ClientOperation>()
  const agent = {}, target = { serverId: '10000000-0000-4000-8000-000000000001', userId: '10000000-0000-4000-8000-000000000002', machineId: '10000000-0000-4000-8000-000000000003', transport: 'relay' as const, name: 'B' }
  let commands = 0, reads = 0
  const dependencies: Record<string, unknown> = {
    '@/services/host': { host: {}, windowTarget: () => target },
    '@/services/acp': { connect: async () => agent },
    '@/services/acp/capability-writes': { clientCapabilityWrites: { available: () => true, supportsTool: () => true, catalogAvailable: () => true, subscribe: () => () => {} } },
    '@/services/capabilities': { callCapability: async () => { reads++; throw new Error('snapshot unavailable') }, onCapabilityNotification: () => () => {} },
  }
  const loader = createSourceLoader(dependencies)
  const { ClientOperations } = loader.load(loader.source('services/acp/operations.ts')) as typeof import('../src/services/acp/operations.ts')
  const operations = new ClientOperations({
    list: async () => [...records.values()],
    put: async entry => { records.set(entry.key, structuredClone(entry)) },
    remove: async key => { records.delete(key) },
  })
  t.after(() => operations.detach())
  const connection = operations.attach(target, { version: 1, methods: [CAPABILITY_INVOKE_METHOD] }, async (method, params) => {
    assert.equal(method, CAPABILITY_INVOKE_METHOD)
    commands++
    return { version: 1, operationId: (params._meta as { operationId: string }).operationId, method, target, sessionId: 's', state: 'completed',
      result: { sessionId: 's', server: 'monkeyai-design', tool: 'canvas_create_image', value: { canvas: true, revision: 1, value: { nodeId: 'created' } } } }
  })
  dependencies['@/services/acp/operations'] = {
    requestWithRecovery: (_agent: unknown, method: ClientOperation['method'], params: Record<string, unknown>) => operations.execute(connection, method, params),
    acknowledgeOperation: (value: unknown) => operations.acknowledge(value),
    recoverOperation: (value: unknown) => operations.recover(value),
  }
  const { designCall } = loader.load(loader.source('services/design/index.ts'))
  const args = { sessionId: 's', expectedRevision: 0, x: 0, y: 0 }
  await assert.rejects(designCall('canvas_create_image', args), /snapshot unavailable/)
  assert.equal(records.size, 1, 'reading the view is part of consuming the command receipt')
  assert.equal([...records.values()][0].state, 'completed')
  assert.equal([...records.values()][0].needsAttention, true)
  await assert.rejects(designCall('canvas_create_image', args), /operation_pending/)
  assert.equal(commands, 1)
  assert.equal(reads, 1)
})

test('concurrent commands receive only their own progress notifications', async () => {
  const listeners = new Set<(method: string, params: any) => void>()
  const pending = new Map<string, () => void>()
  const progress: number[][] = [[], []]
  const loader = createSourceLoader({
    '@/services/host': { host: {}, windowTarget: () => ({ transport: 'relay' }) },
    '@/services/acp': { connect: async () => ({}) },
    '@/services/acp/capability-writes': { clientCapabilityWrites: { available: () => true, supportsTool: () => true, catalogAvailable: () => true, subscribe: () => () => {} } },
    '@/services/acp/operations': {
      requestWithRecovery: async (_agent: unknown, _method: string, params: any, _context: unknown, onPrepared: (id: string) => void) => {
        const id = params.arguments.nodeId
        onPrepared(id)
        await new Promise<void>(resolve => { pending.set(id, resolve) })
        return { value: { value: {} } }
      }, acknowledgeOperation: async () => {},
    },
    '@/services/capabilities': { onCapabilityNotification: (_server: string, listener: (method: string, params: any) => void) => { listeners.add(listener); return () => listeners.delete(listener) } },
  })
  const { designCall } = loader.load(loader.source('services/design/index.ts'))
  const tasks = ['first', 'second'].map((nodeId, index) => designCall('canvas_generate_media', { sessionId: 's', nodeId, expectedRevision: 7 }, { onprogress: (event: { progress: number }) => { progress[index].push(event.progress) } }))
  for (let i = 0; i < 50 && pending.size < 2; i++) await new Promise<void>(resolve => setImmediate(resolve))
  assert.equal(pending.size, 2)
  for (const [operationId, value] of [['first', 25], ['second', 75], ['foreign', 99]] as const) {
    for (const listener of listeners) listener(DESIGN_COMMAND_PROGRESS, { sessionId: 's', tool: 'canvas_generate_media', operationId, progress: value })
  }
  assert.deepEqual(progress, [[25], [75]])
  pending.forEach(finish => finish())
  await Promise.all(tasks)
  assert.equal(listeners.size, 0)
})

test('a late snapshot after switching connections cannot seed the new canvas revision', async () => {
  let change!: () => void, online = true, finish!: (value: unknown) => void
  let reads = 0, writes = 0
  const loader = createSourceLoader({
    '@/services/host': { host: {}, windowTarget: () => ({ transport: 'relay' }) },
    '@/services/acp': { connect: async () => ({}) },
    '@/services/acp/capability-writes': { clientCapabilityWrites: { available: () => online, supportsTool: () => true, catalogAvailable: () => online, subscribe: (listener: () => void) => { change = listener; return () => {} } } },
    '@/services/acp/operations': {
      requestWithRecovery: async (_agent: unknown, _method: string, params: any) => { writes++; assert.equal(params.expectedRevision, 2); return { value: { value: {} } } }, acknowledgeOperation: async () => {},
    },
    '@/services/capabilities': {
      callCapability: async () => { reads++; return reads === 1 ? new Promise(resolve => { finish = resolve }) : { document: { id: 'new', revision: 2, nodes: [] } } },
      onCapabilityNotification: () => () => {},
    },
  })
  const { designCall } = loader.load(loader.source('services/design/index.ts'))
  const old = designCall('canvas_get', { sessionId: 's' })
  online = false; change(); online = true; change()
  finish({ document: { id: 'old', revision: 90, nodes: [] } })
  await assert.rejects(old, /device_target_changed/)
  await designCall('canvas_apply', { sessionId: 's', operation: {} })
  assert.equal(reads, 2)
  assert.equal(writes, 1)
})

test('switching connections during image upload stops subsequent chunks and commands', async () => {
  let change!: () => void, online = true, chunks = 0
  const commands: string[] = []
  const loader = createSourceLoader({
    '@/services/host': { host: { getRuntimeEndpoint: async () => ({ httpBase: 'https://old.test/' }) }, windowTarget: () => ({ transport: 'relay' }) },
    '@/services/acp/uploads': { clientUploads: { uploadBlob: async () => {
      chunks++
      online = false; change(); online = true; change()
      return { uploadId: 'old-slot', dispose: async () => {} }
    } } },
    '@/services/acp': { connect: async () => ({}) },
    '@/services/acp/capability-writes': { clientCapabilityWrites: { available: () => online, supportsTool: () => true, catalogAvailable: () => online, subscribe: (listener: () => void) => { change = listener; return () => {} } } },
    '@/services/acp/operations': {
      requestWithRecovery: async (_agent: unknown, _method: string, params: any) => { commands.push(params.tool); return { value: { value: { uploadId: 'old-slot' } } } }, acknowledgeOperation: async () => {},
    },
    '@/services/capabilities': { onCapabilityNotification: () => () => {} },
  })
  const { designCall } = loader.load(loader.source('services/design/index.ts'))
  await assert.rejects(designCall('canvas_import_image', { sessionId: 's', expectedRevision: 7, dataUrl: 'data:image/png;base64,' + Buffer.alloc(700_000).toString('base64') }), /device_target_changed/)
  assert.equal(chunks, 1)
  assert.deepEqual(commands, [])
})

test('image uploads retain the canvas revision observed before transfer', async () => {
  let revision = 7, refresh!: () => Promise<void>, submittedRevision: unknown
  const loader = createSourceLoader({
    '@/services/host': { host: { getRuntimeEndpoint: async () => ({ httpBase: 'https://device.test/' }) }, windowTarget: () => ({ transport: 'relay' }) },
    '@/services/acp/uploads': { clientUploads: { uploadBlob: async () => {
      revision = 9
      await refresh()
      return { uploadId: 'slot', dispose: async () => {} }
    } } },
    '@/services/acp': { connect: async () => ({}) },
    '@/services/acp/capability-writes': { clientCapabilityWrites: { available: () => true, supportsTool: () => true, catalogAvailable: () => true, subscribe: () => () => {} } },
    '@/services/acp/operations': {
      requestWithRecovery: async (_agent: unknown, _method: string, params: any) => {
        if (params.tool === 'canvas_export_upload') return { value: { value: { uploadId: 'slot' } } }
        submittedRevision = params.expectedRevision
        throw new Error('canvas_revision_conflict')
      }, acknowledgeOperation: async () => {},
    },
    '@/services/capabilities': { callCapability: async () => ({ document: { id: 'canvas', revision, nodes: [] } }), onCapabilityNotification: () => () => {} },
  })
  const { designCall } = loader.load(loader.source('services/design/index.ts'))
  refresh = async () => { await designCall('canvas_get', { sessionId: 's' }) }
  await refresh()
  await assert.rejects(designCall('canvas_import_image', { sessionId: 's', dataUrl: 'data:image/png;base64,YWJj' }), /canvas_revision_conflict/)
  assert.equal(submittedRevision, 7)
})

for (const foreignChange of [false, true]) test(`queued edits advance only across confirmed local commits: foreign=${foreignChange}`, async () => {
  let document: any = { id: 'canvas', revision: 7, updatedAt: 1, nodes: [{ id: 'node', type: 'group', x: 0, y: 0, width: 100, height: 100, zIndex: 0 }] }
  let finish!: () => void
  const gate = new Promise<void>(resolve => { finish = resolve })
  const revisions: number[] = []
  const loader = createSourceLoader({
    '@/services/design': { designCall: async (tool: string, args: any) => {
      if (tool === 'canvas_get') return { document }
      assert.equal(tool, 'canvas_apply')
      revisions.push(args.expectedRevision)
      if (revisions.length === 1) await gate
      if (args.expectedRevision !== document.revision) throw new Error('canvas_revision_conflict')
      const committed = document.revision + 1
      document = { ...document, revision: committed, updatedAt: document.updatedAt + 1, nodes: [{ ...document.nodes[0], x: args.operation.x }] }
      if (foreignChange && revisions.length === 1) document = { ...document, revision: committed + 1, nodes: [{ ...document.nodes[0], x: 999 }] }
      return { document, commandRevision: committed }
    } },
  })
  const store = loader.load(loader.source('entities/design-canvas/store.ts')).useDesignCanvas
  store.setState({ documents: { s: document } })
  const first = store.getState().apply('s', { type: 'node.move', nodeId: 'node', x: 10, y: 0 })
  const second = store.getState().apply('s', { type: 'node.move', nodeId: 'node', x: 20, y: 0 })
  const checked = foreignChange ? assert.rejects(second, /canvas_revision_conflict/) : second
  finish()
  await first
  await checked
  assert.deepEqual(revisions, [7, 8])
  assert.equal(store.getState().documents.s.nodes[0].x, foreignChange ? 999 : 20)
  store.getState().reset()
})
