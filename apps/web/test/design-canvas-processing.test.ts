/**
 * [INPUT]: 画布实体状态、受控媒体请求、图片副本及原始标题。
 * [OUTPUT]: 验证图片任务隔离、失败恢复和消除结果的命名与落点。
 * [POS]: 桌面媒体操作的状态回归，记录原图与副本各自的写入请求。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { createSourceLoader } from './helpers/load-source.ts'

/** 设计能力的调用经 services/design；测试里转给同一个 agent 替身，工具名当方法名 */
const designVia = (connect: () => Promise<any>) => ({ designCall: async (tool: string, params: any) => (await connect()).request(tool, params), DESIGN_MEDIA_TIMEOUT_MS: 600_000 })


test('selection sync preserves multi-select ordering before a prompt is sent', async () => {
  const requests: any[] = []
  let releaseFirst!: () => void
  const firstRequest = new Promise<void>(resolve => { releaseFirst = resolve })
  const agent = {
    request: async (_method: string, params: any) => {
      requests.push(params)
      if (requests.length === 1) await firstRequest
      return { selection: { nodeIds: params.nodeIds ?? [], focusedNodeId: params.focusedNodeId } }
    },
  }
  const loader = createSourceLoader({
    '@/services/acp': { connect: async () => agent }, '@/services/design': designVia(async () => agent),
    '@/services/host': { host: {} },
    '@/entities/account/store': { useAuth: { getState: () => ({}) } },
  })
  const { useDesignCanvas } = loader.load(loader.source('entities/design-canvas/store.ts'))
  useDesignCanvas.getState().reset()

  useDesignCanvas.getState().select('session', ['background'], 'background')
  useDesignCanvas.getState().select('session', ['background', 'copy'], 'copy')
  const synced = useDesignCanvas.getState().syncSelection('session')
  await new Promise(resolve => setTimeout(resolve, 0))
  assert.equal(requests.length, 1, '后续选区必须等待前一个同步完成，不能乱序覆盖')

  releaseFirst()
  await synced
  assert.deepEqual(requests.map(request => request.nodeIds), [
    ['background'],
    ['background', 'copy'],
    ['background', 'copy'],
  ])
  assert.equal(requests.at(-1).focusedNodeId, 'copy')
})

test('sending after deleting a selected canvas node drops its stale selection', async () => {
  const requests: string[][] = []
  const loader = createSourceLoader({
    '@/services/acp': { connect: async () => ({ request: async (_method: string, params: any) => {
      requests.push(params.nodeIds)
      if (params.nodeIds.includes('deleted')) throw new Error('canvas_node_not_found')
      return { selection: { nodeIds: params.nodeIds } }
    } }) }, '@/services/design': designVia(async () => ({ request: async (_method: string, params: any) => {
      requests.push(params.nodeIds)
      if (params.nodeIds.includes('deleted')) throw new Error('canvas_node_not_found')
      return { selection: { nodeIds: params.nodeIds } }
    } })),
    '@/services/host': { host: {} },
    '@/entities/account/store': { useAuth: { getState: () => ({}) } },
  })
  const { useDesignCanvas } = loader.load(loader.source('entities/design-canvas/store.ts'))
  useDesignCanvas.getState().reset()
  useDesignCanvas.setState({
    documents: { session: { id: 'canvas', updatedAt: 2, nodes: [{ id: 'kept', type: 'image' }] } },
    selected: { session: { nodeIds: ['deleted', 'kept'], focusedNodeId: 'deleted' } },
  })

  await useDesignCanvas.getState().syncSelection('session')
  assert.deepEqual(requests, [['kept']])
  assert.deepEqual(useDesignCanvas.getState().selected.session, { nodeIds: ['kept'] })
})

test('upscale creates and processes an independent image copy', async () => {
  const requests: Array<{ method: string; params: any }> = []
  let document: any = {
    id: 'canvas',
    nodes: [{ id: 'source', type: 'image', title: '花朵', source: 'source.png', x: 10, y: 20, width: 200, height: 100, zIndex: 2 }],
    updatedAt: 1,
  }
  const agent = {
    request: async (method: string, params: any) => {
      requests.push({ method, params })
      if (params.operation?.type === 'node.create') {
        document = { ...document, nodes: [...document.nodes, params.operation.node], updatedAt: 2 }
        return { document }
      }
      if (params.action === 'upscale') {
        const copy = document.nodes.find((node: any) => node.id === params.nodeId)
        document = {
          ...document,
          nodes: document.nodes.map((node: any) => node.id === params.nodeId ? { ...copy, title: '花朵 · 高清', source: 'upscaled.png' } : node),
          updatedAt: 3,
        }
        return { document, nodeIds: [params.nodeId] }
      }
      return { selection: { nodeIds: params.nodeIds ?? [] } }
    },
  }
  const loader = createSourceLoader({
    '@/services/acp': { connect: async () => agent }, '@/services/design': designVia(async () => agent),
    '@/services/host': { host: {} },
    '@/entities/account/store': { useAuth: { getState: () => ({}) } },
  })
  const { useDesignCanvas } = loader.load(loader.source('entities/design-canvas/store.ts'))
  useDesignCanvas.getState().reset()
  useDesignCanvas.setState({ documents: { session: document } })

  await useDesignCanvas.getState().split('session', 'source', false, 'upscale')

  const create = requests.find(request => request.params.operation?.type === 'node.create')!
  const copy = create.params.operation.node
  const upscale = requests.find(request => request.params.action === 'upscale')!
  assert.equal(copy.title, '花朵 · 高清副本')
  assert.equal(copy.x, 250)
  assert.equal(copy.zIndex, 3)
  assert.notEqual(copy.id, 'source')
  assert.equal(upscale.params.nodeId, copy.id)
  assert.equal(upscale.params.replaceNodeId, copy.id)
  assert.deepEqual(useDesignCanvas.getState().documents.session.nodes.map((node: any) => node.id), ['source', copy.id])
  assert.equal(useDesignCanvas.getState().documents.session.nodes[0].source, 'source.png')
  assert.equal(useDesignCanvas.getState().documents.session.nodes[1].source, 'upscaled.png')
  assert.deepEqual(useDesignCanvas.getState().processing.session, {})
  assert.deepEqual(useDesignCanvas.getState().splitting.session, {})
})

test('pen cutout selects the newly created draggable image', async () => {
  const requests: Array<{ method: string; params: any }> = []
  const source = { id: 'source', type: 'image', title: '图标', source: 'source.png', x: 10, y: 20, width: 200, height: 100, zIndex: 2 }
  const cutout = { ...source, id: 'cutout', title: '图标 · 钢笔抠图', source: 'cutout.png', x: 242, width: 120, height: 80, zIndex: 3 }
  const agent = { request: async (method: string, params: any) => {
    requests.push({ method, params })
    if (params.action === 'pen_cutout') return { document: { id: 'canvas', nodes: [source, cutout], updatedAt: 2 }, nodeIds: ['cutout'] }
    return { selection: { nodeIds: params.nodeIds ?? [], focusedNodeId: params.focusedNodeId } }
  } }
  const loader = createSourceLoader({
    '@/services/acp': { connect: async () => agent }, '@/services/design': designVia(async () => agent),
    '@/services/host': { host: {} }, '@/entities/account/store': { useAuth: { getState: () => ({}) } },
  })
  const { useDesignCanvas } = loader.load(loader.source('entities/design-canvas/store.ts'))
  useDesignCanvas.getState().reset()
  useDesignCanvas.setState({ documents: { session: { id: 'canvas', nodes: [source], updatedAt: 1 } }, selected: { session: { nodeIds: ['source'], focusedNodeId: 'source' } } })

  await useDesignCanvas.getState().media('session', { nodeId: 'source', action: 'pen_cutout', path: [
    { point: { x: 0.1, y: 0.1 } }, { point: { x: 0.9, y: 0.1 } }, { point: { x: 0.5, y: 0.9 } },
  ] })

  assert.deepEqual(useDesignCanvas.getState().selected.session, { nodeIds: ['cutout'], focusedNodeId: 'cutout' })
  assert.deepEqual(useDesignCanvas.getState().documents.session.nodes.map((node: any) => node.id), ['source', 'cutout'])
  assert.equal(useDesignCanvas.getState().documents.session.nodes[1].locked, undefined, '新图应保持可拖动和缩放')
  assert.equal(requests.find(request => request.params.action === 'pen_cutout')!.params.nodeId, 'source')
})

test('legacy HTML posters extract layers from their saved preview', async () => {
  const requests: Array<{ method: string; params: any }> = []
  let document: any = {
    id: 'canvas',
    nodes: [{ id: 'poster', type: 'html', title: '五仁月饼', entry: 'artifacts/poster/index.html', preview: 'previews/poster.png', x: 10, y: 20, width: 800, height: 1000, zIndex: 2 }],
    updatedAt: 1,
  }
  const agent = {
    request: async (method: string, params: any) => {
      requests.push({ method, params })
      if (params.operation?.type === 'node.create') {
        document = { ...document, nodes: [...document.nodes, params.operation.node], updatedAt: 2 }
        return { document }
      }
      if (params.action === 'extract_layers') return { document, nodeIds: [params.nodeId] }
      return { selection: { nodeIds: params.nodeIds ?? [] } }
    },
  }
  const loader = createSourceLoader({
    '@/services/acp': { connect: async () => agent }, '@/services/design': designVia(async () => agent),
    '@/services/host': { host: {} },
    '@/entities/account/store': { useAuth: { getState: () => ({}) } },
  })
  const { useDesignCanvas } = loader.load(loader.source('entities/design-canvas/store.ts'))
  useDesignCanvas.getState().reset()
  useDesignCanvas.setState({ documents: { session: document } })

  await useDesignCanvas.getState().split('session', 'poster')

  const copy = requests.find(request => request.params.operation?.type === 'node.create')!.params.operation.node
  const extraction = requests.find(request => request.params.action === 'extract_layers')!
  assert.deepEqual({ type: copy.type, source: copy.source, title: copy.title }, { type: 'image', source: 'previews/poster.png', title: '五仁月饼 · 分层副本' })
  assert.equal(copy.x, 850)
  assert.equal(copy.y, 20)
  assert.equal(extraction.params.nodeId, copy.id)
  assert.equal(extraction.params.replaceNodeId, copy.id)
  assert.equal(document.nodes[0].type, 'html', '原海报应保留')
})

test('repair creates and processes an independent image copy', async () => {
  const requests: Array<{ method: string; params: any }> = []
  let document: any = {
    id: 'canvas',
    nodes: [{ id: 'source', type: 'image', title: '花朵', source: 'source.png', x: 10, y: 20, width: 200, height: 100, zIndex: 2 }],
    updatedAt: 1,
  }
  const agent = {
    request: async (method: string, params: any) => {
      requests.push({ method, params })
      if (params.operation?.type === 'node.create') {
        document = { ...document, nodes: [...document.nodes, params.operation.node], updatedAt: 2 }
        return { document }
      }
      if (params.action === 'repair') {
        const copy = document.nodes.find((node: any) => node.id === params.nodeId)
        document = { ...document, nodes: document.nodes.map((node: any) => node.id === params.nodeId ? { ...copy, title: '花朵 · 修复', source: 'repaired.png' } : node), updatedAt: 3 }
        return { document, nodeIds: [params.nodeId] }
      }
      return { selection: { nodeIds: params.nodeIds ?? [] } }
    },
  }
  const loader = createSourceLoader({
    '@/services/acp': { connect: async () => agent }, '@/services/design': designVia(async () => agent),
    '@/services/host': { host: {} },
    '@/entities/account/store': { useAuth: { getState: () => ({}) } },
  })
  const { useDesignCanvas } = loader.load(loader.source('entities/design-canvas/store.ts'))
  useDesignCanvas.getState().reset()
  useDesignCanvas.setState({ documents: { session: document } })

  await useDesignCanvas.getState().split('session', 'source', false, 'repair')

  const copy = requests.find(request => request.params.operation?.type === 'node.create')!.params.operation.node
  const repair = requests.find(request => request.params.action === 'repair')!
  assert.equal(copy.title, '花朵 · 修复副本')
  assert.equal(copy.x, 250)
  assert.notEqual(copy.id, 'source')
  assert.equal(repair.params.nodeId, copy.id)
  assert.equal(repair.params.replaceNodeId, copy.id)
  assert.equal(useDesignCanvas.getState().documents.session.nodes[0].source, 'source.png')
  assert.equal(useDesignCanvas.getState().documents.session.nodes[1].source, 'repaired.png')
  assert.deepEqual(useDesignCanvas.getState().processing.session, {})
})

test('layer extraction stores real backend progress for its processing copy', () => {
  const loader = createSourceLoader({
    '@/services/acp': { connect: async () => ({}) }, '@/services/design': designVia(async () => ({})),
    '@/services/host': { host: {} },
    '@/entities/account/store': { useAuth: { getState: () => ({}) } },
  })
  const { useDesignCanvas } = loader.load(loader.source('entities/design-canvas/store.ts'))
  useDesignCanvas.getState().reset()
  useDesignCanvas.setState({ splitting: { session: { copy: { nodeId: 'copy', action: 'extract_layers', status: 'running' } } } })

  useDesignCanvas.getState().mediaProgress({ sessionId: 'session', nodeId: 'other', stage: 'generating', current: 1, total: 3 })
  assert.equal(useDesignCanvas.getState().splitting.session.copy.progress, undefined)
  useDesignCanvas.getState().mediaProgress({ sessionId: 'session', nodeId: 'copy', stage: 'generating', current: 1, total: 3 })
  assert.deepEqual(useDesignCanvas.getState().splitting.session.copy.progress, { sessionId: 'session', nodeId: 'copy', stage: 'generating', current: 1, total: 3 })
})

test('failed image processing can be dismissed without blocking the canvas', () => {
  const loader = createSourceLoader({
    '@/services/acp': { connect: async () => ({}) }, '@/services/design': designVia(async () => ({})),
    '@/services/host': { host: {} },
    '@/entities/account/store': { useAuth: { getState: () => ({}) } },
  })
  const { useDesignCanvas } = loader.load(loader.source('entities/design-canvas/store.ts'))
  useDesignCanvas.getState().reset()
  useDesignCanvas.setState({
    processing: { session: {} },
    errors: { session: '响应文本为空或过长' },
    splitting: { session: { copy: { nodeId: 'copy', action: 'extract_layers', status: 'failed', error: '响应文本为空或过长' } } },
  })

  useDesignCanvas.getState().dismissSplitFailure('session', 'copy')

  assert.deepEqual(useDesignCanvas.getState().processing.session, {})
  assert.deepEqual(useDesignCanvas.getState().splitting.session, {})
  assert.equal(useDesignCanvas.getState().errors.session, undefined)
})

for (const resultTitle of [undefined, '花朵 · إزالة العناصر']) test(`erase preserves the original and the ${resultTitle ? 'localized' : 'legacy'} copy title`, async () => {
  const requests: Array<{ method: string; params: any }> = []
  let document: any = {
    id: 'canvas',
    nodes: [{ id: 'source', type: 'image', title: '花朵', source: 'source.png', x: 10, y: 20, width: 200, height: 100, zIndex: 2 }],
    updatedAt: 1,
  }
  const agent = {
    request: async (method: string, params: any) => {
      requests.push({ method, params })
      if (params.operation?.type === 'node.create') {
        document = { ...document, nodes: [...document.nodes, params.operation.node], updatedAt: 2 }
        return { document }
      }
      if (params.action === 'erase') {
        const copy = document.nodes.find((node: any) => node.id === params.replaceNodeId)
        document = { ...document, nodes: document.nodes.map((node: any) => node.id === params.replaceNodeId ? { ...copy, title: params.resultTitle ?? '花朵 · 智能消除', source: 'erased.png' } : node), updatedAt: 3 }
        return { document, nodeIds: [params.replaceNodeId] }
      }
      return { selection: { nodeIds: params.nodeIds ?? [] } }
    },
  }
  const loader = createSourceLoader({
    '@/services/acp': { connect: async () => agent }, '@/services/design': designVia(async () => agent),
    '@/services/host': { host: {} },
    '@/entities/account/store': { useAuth: { getState: () => ({}) } },
  })
  const { useDesignCanvas } = loader.load(loader.source('entities/design-canvas/store.ts'))
  useDesignCanvas.getState().reset()
  useDesignCanvas.setState({ documents: { session: document } })
  const strokes = [{ points: [{ x: 0.2, y: 0.5 }, { x: 0.8, y: 0.5 }], radius: 0.1 }, { points: [{ x: 0.5, y: 0.2 }], radius: 0.05 }]

  await useDesignCanvas.getState().erase('session', 'source', strokes, resultTitle)

  const create = requests.find(request => request.params.operation?.type === 'node.create')!
  const copy = create.params.operation.node
  const erase = requests.find(request => request.params.action === 'erase')!
  assert.equal(copy.title, resultTitle ?? '花朵 · 消除副本')
  assert.equal(erase.params.resultTitle, resultTitle)
  assert.equal(copy.x, 250)
  assert.notEqual(copy.id, 'source')
  assert.equal(erase.params.nodeId, copy.id)
  assert.equal(erase.params.replaceNodeId, copy.id)
  assert.deepEqual(erase.params.strokes, strokes)
  assert.equal(erase.params.radius, undefined)
  assert.deepEqual(useDesignCanvas.getState().documents.session.nodes.map((node: any) => node.id), ['source', copy.id])
  assert.equal(useDesignCanvas.getState().documents.session.nodes[0].source, 'source.png')
  assert.equal(useDesignCanvas.getState().documents.session.nodes[1].source, 'erased.png')
  assert.equal(useDesignCanvas.getState().documents.session.nodes[1].title, resultTitle ?? '花朵 · 智能消除')
  assert.deepEqual(useDesignCanvas.getState().processing.session, {})
  assert.deepEqual(useDesignCanvas.getState().splitting.session, {})
})

for (const action of ['remove_background', 'extract_layers', 'upscale', 'repair', 'erase'] as const) {
  for (const fails of [false, true]) {
    test(`${action} only locks its copy and preserves original moves on ${fails ? 'failure' : 'success'}`, async () => {
      const source = { id: 'source', type: 'image', title: '原图', source: 'source.png', x: 10, y: 20, width: 200, height: 100, zIndex: 2 }
      let document: any = { id: 'canvas', nodes: [source], updatedAt: 1 }
      let finish!: () => void
      let started!: () => void
      const mediaStarted = new Promise<void>(resolve => { started = resolve })
      let copyId = ''
      const loader = createSourceLoader({
        '@/services/design': { DESIGN_MEDIA_TIMEOUT_MS: 600_000, designCall: async (tool: string, params: any) => {
          if (tool === 'canvas_select') return {}
          if (tool === 'canvas_apply') {
            const operation = params.operation
            document = { ...document, updatedAt: document.updatedAt + 1, nodes: operation.type === 'node.create'
              ? [...document.nodes, operation.node]
              : document.nodes.map((node: any) => node.id === operation.nodeId ? { ...node, x: operation.x, y: operation.y } : node) }
            return { document }
          }
          assert.equal(tool, 'canvas_media')
          copyId = params.replaceNodeId
          assert.equal(params.nodeId, copyId, '读取和写回都使用独立副本，不让 Provider 再锁住原图')
          const snapshot = document
          return new Promise((resolve, reject) => {
            finish = () => fails ? reject(new Error('processing failed')) : resolve({
              document: { ...snapshot, updatedAt: document.updatedAt + 1, nodes: snapshot.nodes.map((node: any) => node.id === copyId ? { ...node, source: 'processed.png' } : node) },
              nodeIds: [copyId],
            })
            started()
          })
        } },
        '@/services/host': { host: {} }, '@/services/acp': {},
        '@/entities/account/store': { useAuth: { getState: () => ({}) } },
      })
      const { useDesignCanvas } = loader.load(loader.source('entities/design-canvas/store.ts'))
      useDesignCanvas.setState({ documents: { session: document } })
      const work = action === 'erase'
        ? useDesignCanvas.getState().erase('session', 'source', [{ points: [{ x: 0.5, y: 0.5 }], radius: 0.1 }])
        : useDesignCanvas.getState().split('session', 'source', false, action)
      const settled = work.then(() => undefined, (error: Error) => error)
      await mediaStarted
      assert.equal(useDesignCanvas.getState().isNodeBusy('session', 'source'), false, '副本处理期间原图不应锁定')
      assert.equal(useDesignCanvas.getState().isNodeBusy('session', copyId), true)
      await assert.rejects(useDesignCanvas.getState().apply('session', { type: 'node.move', nodeId: copyId, x: 99, y: 99 }), /canvas_node_busy/)
      await useDesignCanvas.getState().apply('session', { type: 'node.move', nodeId: 'source', x: 80, y: 90 })
      await useDesignCanvas.getState().undo('session')
      assert.equal(useDesignCanvas.getState().documents.session.nodes.find((node: any) => node.id === 'source').x, 10)
      await useDesignCanvas.getState().redo('session')
      // 原图随后被另一项任务占用；副本结束不能清除另一项任务的保护。
      useDesignCanvas.setState({ processing: { session: { ...useDesignCanvas.getState().processing.session, source: true } } })
      finish()
      const error = await settled
      assert.equal(error?.message, fails ? 'processing failed' : undefined)
      const result = useDesignCanvas.getState()
      assert.deepEqual(result.documents.session.nodes.find((node: any) => node.id === 'source'), { ...source, x: 80, y: 90 })
      assert.equal(result.isNodeBusy('session', copyId), false)
      assert.deepEqual(result.processing.session, { source: true }, '只释放当前副本的锁')
      assert.equal(result.splitting.session[copyId]?.status, fails ? 'failed' : undefined)
      if (!fails) assert.equal(result.documents.session.nodes.find((node: any) => node.id === copyId).source, 'processed.png')
    })
  }
}

test('concurrent media responses keep both node results', async () => {
  const pending = new Map<string, (value: any) => void>()
  const original = [
    { id: 'first', type: 'image', source: 'first.png', x: 0, y: 0, width: 100, height: 100, zIndex: 1 },
    { id: 'second', type: 'image', source: 'second.png', x: 120, y: 0, width: 100, height: 100, zIndex: 2 },
  ]
  const document = { id: 'canvas', nodes: original, updatedAt: 1 }
  const agent = {
    request: async (_method: string, params: any) => new Promise(resolve => pending.set(params.nodeId, resolve)),
  }
  const loader = createSourceLoader({
    '@/services/acp': { connect: async () => agent }, '@/services/design': designVia(async () => agent),
    '@/services/host': { host: {} },
    '@/entities/account/store': { useAuth: { getState: () => ({}) } },
  })
  const { useDesignCanvas } = loader.load(loader.source('entities/design-canvas/store.ts'))
  useDesignCanvas.getState().reset()
  useDesignCanvas.setState({ documents: { session: document }, selected: { session: { nodeIds: ['second'], focusedNodeId: 'second' } } })

  const first = useDesignCanvas.getState().media('session', { nodeId: 'first', replaceNodeId: 'first', action: 'upscale' })
  const second = useDesignCanvas.getState().media('session', { nodeId: 'second', replaceNodeId: 'second', action: 'repair' })
  assert.deepEqual(useDesignCanvas.getState().processing.session, { first: true, second: true })
  await Promise.resolve()

  pending.get('second')!({ document: { ...document, nodes: [original[0], { ...original[1], source: 'second-repaired.png' }], updatedAt: 2 }, nodeIds: ['second'] })
  await second
  assert.deepEqual(useDesignCanvas.getState().processing.session, { first: true })
  pending.get('first')!({ document: { ...document, nodes: [{ ...original[0], source: 'first-upscaled.png' }, original[1]], updatedAt: 3 }, nodeIds: ['first'] })
  await first

  assert.deepEqual(useDesignCanvas.getState().processing.session, {})
  assert.deepEqual(useDesignCanvas.getState().documents.session.nodes.map((node: any) => node.source), ['second-repaired.png', 'first-upscaled.png'])
})
