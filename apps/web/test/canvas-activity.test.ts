/**
 * [INPUT]: 真实画布状态、节点操作与隔离的设计服务。
 * [OUTPUT]: 验证活动、并发编辑、选区同步和新旧合成结果的识别。
 * [POS]: 桌面画布实体回归，以节点身份与源路径校验选区变化。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
import assert from 'node:assert/strict'
import test from 'node:test'
import { createSourceLoader } from './helpers/load-source.ts'

function fixture(call: (tool: string, input: any) => Promise<any>) {
  const loader = createSourceLoader({
    '@/services/design': { designCall: call, DESIGN_MEDIA_TIMEOUT_MS: 600_000 },
    '@/services/host': { host: {} }, '@/services/acp': {},
    '@/entities/auth/store': { useAuth: { getState: () => ({}) } },
  })
  return { store: loader.load(loader.source('entities/design-canvas/store.ts')).useDesignCanvas, loader }
}

const image = (id: string) => ({ id, type: 'image', source: `${id}.png`, x: 0, y: 0, width: 100, height: 100, zIndex: 0 })
const initial = () => ({ id: 'canvas', nodes: [image('a'), image('b')], updatedAt: 1 })

test('creation notifications select only successful composites in an empty selection', () => {
  const uuid = '3a324726-5c22-4b70-ad7a-7c2a9a29806f'
  const legacy = { ...image(uuid), source: `assets/images/${uuid}.png`, title: 'Affiche — ملصق' }
  const modern = { ...image('new-result'), compositeKey: 'current:bg,text', title: '京都' }
  const ordinary = { ...image('imported'), source: legacy.source, title: '合成海报' }
  for (const [node, selected, expectId] of [
    [legacy, [], legacy.id], [modern, [], modern.id], [ordinary, [], undefined],
    [{ ...modern, compositeError: 'render_failed' }, [], undefined], [modern, ['b'], 'b'],
  ] as const) {
    const { store } = fixture(async () => ({}))
    const original = initial()
    store.setState({ documents: { s: original }, selected: { s: { nodeIds: [...selected], focusedNodeId: selected.at(0) } } })
    store.getState().changed({ sessionId: 's', document: { ...original, updatedAt: 2, nodes: [...original.nodes, node] }, operation: { type: 'node.create', node } })
    assert.deepEqual(store.getState().selected.s.nodeIds, expectId ? [expectId] : [])
  }
})

test('canvas reveal recognizes writes but excludes reads, pending calls and unrelated media', () => {
  const { loader } = fixture(async () => ({}))
  const { agentWritesCanvas } = loader.load(loader.source('entities/design-canvas/activity.ts'))
  const nodes = [{ ...image('page'), type: 'html', entry: 'artifacts/page/index.html' }, image('image')]
  const writes = (name: string, input: unknown = {}, status = 'in_progress') =>
    agentWritesCanvas(nodes, { call: { name, input, status } }, '/workspace', '.monkeyai/design/c')
  for (const name of ['canvas_create_html', 'canvas_create_text', 'canvas_create_image', 'canvas_create_video',
    'canvas_add_artifact_asset', 'canvas_commit_html', 'canvas_compose_media_project',
    'canvas_create_layer_group', 'canvas_group_story_assets', 'canvas_update_node', 'canvas_delete_node']) {
    assert.equal(writes('mcp__monkeyai-canvas__' + name), true, name)
    assert.equal(writes(name, {}, 'completed'), true, '快速完成的写入也会触发')
    assert.equal(writes(name, {}, 'pending'), false, '审批前不触发')
    assert.equal(writes(name, {}, 'failed'), false)
  }
  for (const name of ['canvas_get_document', 'canvas_get_selection', 'design_await_style_choice',
    'design_catalog_search', 'canvas_prepare_pptx', 'canvas_capture_preview', 'Read', 'Bash', 'ExecuteCode']) {
    assert.equal(writes(name), false, name)
  }
  assert.equal(writes('canvas_production', { action: 'read' }), false)
  assert.equal(writes('canvas_production'), false)
  assert.equal(writes('canvas_production', { action: 'write' }), true)
  assert.equal(writes('canvas_capture_preview', { include_node_ids: [] }), false)
  assert.equal(writes('canvas_capture_preview', { include_node_ids: ['image'] }), true)
  for (const name of ['media_generate_image', 'media_edit_image', 'media_generate_video']) {
    assert.equal(writes(name), false, '仅生成工作区文件不展开画布')
    assert.equal(writes(name, { anchor_node_id: 'missing' }), false)
    assert.equal(writes(name, { anchor_node_id: 'image' }), true)
  }
  for (const name of ['Write', 'Edit']) {
    assert.equal(writes(name, { file_path: '/workspace/.monkeyai/design/c/artifacts/page/style.css' }), true)
    assert.equal(writes(name, { file_path: '/workspace/unrelated.ts' }), false)
    assert.equal(writes(name, { file_path: '/other/.monkeyai/design/c/artifacts/page/index.html' }), false)
  }
  assert.equal(writes('apply_patch', { patch: '*** Begin Patch\n*** Update File: .monkeyai/design/c/artifacts/page/index.html\n*** End Patch' }), true)
})

test('only actual targets block mutations and history, and stale activity snapshots cannot relock nodes', async () => {
  let document = initial(), requests = 0
  const { store } = fixture(async (tool, input) => {
    if (tool === 'canvas_select') return {}
    if (tool === 'canvas_get') return { document, activity: { sessionId: 's', revision: 1, tasks: [{ nodeId: 'a', kind: 'generating' }] } }
    assert.equal(tool, 'canvas_apply')
    requests++
    const operation = input.operation
    document = { ...document, updatedAt: document.updatedAt + 1, nodes: document.nodes.map(node => node.id === operation.nodeId ? { ...node, x: operation.x, y: operation.y } : node) }
    return { document }
  })
  await store.getState().load('s')
  assert.equal(store.getState().isNodeBusy('s', 'a'), true)
  assert.equal(store.getState().isNodeBusy('s', 'b'), false)
  await assert.rejects(store.getState().apply('s', { type: 'node.move', nodeId: 'a', x: 10, y: 10 }), /canvas_node_busy/)
  await store.getState().apply('s', { type: 'node.move', nodeId: 'b', x: 20, y: 30 })
  await store.getState().undo('s')
  assert.equal(store.getState().documents.s.nodes.find((node: any) => node.id === 'b').x, 0, 'a 运行时仍可撤销 b')
  store.getState().activityChanged({ sessionId: 's', revision: 2, tasks: [{ nodeId: 'b', kind: 'processing' }] })
  const before = requests
  await store.getState().redo('s')
  assert.equal(requests, before, '重做实际涉及运行节点时受保护')
  store.getState().activityChanged({ sessionId: 's', revision: 3, tasks: [] })
  store.getState().activityChanged({ sessionId: 's', revision: 2, tasks: [{ nodeId: 'a', kind: 'generating' }] })
  assert.equal(store.getState().isNodeBusy('s', 'a'), false)
  await store.getState().redo('s')
  assert.equal(store.getState().documents.s.nodes.find((node: any) => node.id === 'b').x, 20)
  store.getState().setAgentBusyNodes('s', ['b'])
  await assert.rejects(store.getState().apply('s', { type: 'node.delete', nodeId: 'b' }), /canvas_node_busy/)
  store.getState().reset()
  assert.deepEqual(store.getState().activity, {})
  assert.deepEqual(store.getState().agentProcessing, {})
})

test('concurrent container creation preserves both results and unrelated canvas changes', async () => {
  const pending = new Map<string, (value: unknown) => void>()
  const original = initial()
  const { store } = fixture(async (tool, input) => {
    if (tool === 'canvas_select') return {}
    if (tool === 'canvas_create_text') return new Promise(resolve => pending.set(input.title, resolve))
    throw new Error(tool)
  })
  store.setState({ documents: { s: original } })
  const first = store.getState().createText('s', { x: 0, y: 0, title: 'one' })
  const second = store.getState().createText('s', { x: 200, y: 0, title: 'two' })
  const moved = { ...original, updatedAt: 4, nodes: original.nodes.map(node => node.id === 'b' ? { ...node, x: 88 } : node) }
  store.getState().changed({ sessionId: 's', document: moved, operation: { type: 'node.move', nodeId: 'b', x: 88, y: 0 } })
  for (const id of ['two', 'one']) {
    const node = { ...image(id), type: 'text', source: undefined, content: id }
    pending.get(id)!({ document: { ...original, updatedAt: 2, nodes: [...original.nodes, node] }, nodeIds: [id] })
    await (id === 'two' ? second : first)
  }
  assert.deepEqual(store.getState().documents.s.nodes.map((node: any) => node.id).sort(), ['a', 'b', 'one', 'two'])
  assert.equal(store.getState().documents.s.nodes.find((node: any) => node.id === 'b').x, 88)
})

test('a generation response does not steal a selection changed while the task was running', async () => {
  let finish!: (value: unknown) => void
  const document = initial()
  const { store } = fixture(async tool => tool === 'canvas_generate_media' ? new Promise(resolve => { finish = resolve }) : {})
  store.setState({ documents: { s: document } })
  store.getState().select('s', ['a'], 'a')
  const generating = store.getState().generate('s', { kind: 'image', nodeId: 'a', prompt: 'test', parameters: {} })
  store.getState().select('s', ['b'], 'b')
  finish({ document: { ...document, updatedAt: 2, nodes: [{ ...image('a'), source: 'new.png' }, image('b')] }, nodeIds: ['a'] })
  await generating
  assert.equal(store.getState().selected.s.focusedNodeId, 'b')
  assert.equal(store.getState().isNodeBusy('s', 'a'), false)
})

test('a late response cannot revert content the user edited while it was running', async () => {
  let finish!: (value: unknown) => void
  const { store } = fixture(async tool => tool === 'canvas_generate_media' ? new Promise(resolve => { finish = resolve }) : {})
  store.setState({ documents: { s: initial() } })
  const generating = store.getState().generate('s', { kind: 'image', nodeId: 'a', prompt: 'test', parameters: {} })
  const edited = { ...initial(), updatedAt: 3, nodes: [{ ...image('a'), title: 'user edit' }, image('b')] }
  store.getState().changed({ sessionId: 's', document: edited, operation: { type: 'node.update', nodeId: 'a', patch: { title: 'user edit' } } })
  finish({ document: { ...initial(), updatedAt: 2, nodes: [{ ...image('a'), title: 'initial' }, image('b')] }, nodeIds: ['a'] })
  await generating
  assert.equal(store.getState().documents.s.nodes.find((node: any) => node.id === 'a').title, 'user edit', '迟到结果不能撤回用户已保存的新修改')
  assert.equal(store.getState().documents.s.updatedAt, 3)
})

test('a provider change during generation does not cancel selecting the new result', async () => {
  let finish!: (value: unknown) => void
  const { store } = fixture(async tool => tool === 'canvas_generate_media' ? new Promise(resolve => { finish = resolve }) : {})
  store.setState({ documents: { s: initial() } })
  store.getState().select('s', ['a'], 'a')
  const generating = store.getState().generate('s', { kind: 'image', nodeId: 'a', prompt: 'test', parameters: {} })
  const renamed = { ...initial(), updatedAt: 3, nodes: [image('a'), { ...image('b'), title: 'renamed' }] }
  store.getState().changed({ sessionId: 's', document: renamed, operation: { type: 'node.update', nodeId: 'b', patch: { title: 'renamed' } } })
  finish({ document: { ...renamed, updatedAt: 4, nodes: [...renamed.nodes, image('c')] }, nodeIds: ['c'] })
  await generating
  assert.equal(store.getState().selected.s.focusedNodeId, 'c', '用户没有切换选区时，生成完成应选中新结果')
})

test('a running member protects group moves but does not lock idle siblings', async () => {
  const { store } = fixture(async () => { throw new Error('运行组不应提交修改') })
  const nodes = [{ id: 'group', type: 'group', x: 0, y: 0, width: 300, height: 100, zIndex: 0 }, { ...image('a'), groupId: 'group' }, { ...image('b'), groupId: 'group' }]
  store.setState({ documents: { s: { id: 'canvas', updatedAt: 1, nodes } } })
  store.getState().activityChanged({ sessionId: 's', revision: 1, tasks: [{ nodeId: 'a', kind: 'generating' }] })
  assert.equal(store.getState().isNodeBusy('s', 'group'), true)
  assert.equal(store.getState().isNodeBusy('s', 'b'), false)
  await assert.rejects(store.getState().apply('s', { type: 'node.move', nodeId: 'group', x: 20, y: 20 }), /canvas_node_busy/)
})

test('Agent HTML writes protect their exact artifact, never the current selection or read-only tools', () => {
  const { loader } = fixture(async () => ({}))
  const { agentHtmlNodeIds } = loader.load(loader.source('entities/design-canvas/activity.ts'))
  const nodes = ['one', 'two'].map(id => ({ ...image(id), type: 'html', entry: `artifacts/${id}/index.html` }))
  const calls = {
    write: { name: 'Write', status: 'in_progress', input: { file_path: '/workspace/.monkeyai/design/c/artifacts/one/style.css' } },
    read: { name: 'Read', status: 'in_progress', input: { file_path: '/workspace/.monkeyai/design/c/artifacts/two/index.html' } },
    done: { name: 'Edit', status: 'completed', input: { file_path: '/workspace/.monkeyai/design/c/artifacts/two/index.html' } },
    outside: { name: 'Write', status: 'in_progress', input: { file_path: '/other/.monkeyai/design/c/artifacts/two/index.html' } },
  }
  assert.deepEqual(agentHtmlNodeIds(nodes, calls, '/workspace', '.monkeyai/design/c'), ['one'])
  assert.deepEqual(agentHtmlNodeIds(nodes, { patch: { name: 'apply_patch', status: 'in_progress', input: { patch: '*** Begin Patch\n*** Update File: .monkeyai/design/c/artifacts/two/index.html\n*** End Patch' } } }, '/workspace', '.monkeyai/design/c'), ['two'])
})
