import { create } from 'zustand'
import type { CanvasChangedNotification, CanvasDocument, CanvasJuryResult, CanvasMediaProgressNotification, CanvasMediaRequest, CanvasMediaResponse, CanvasNode, CanvasOperation, CanvasPreviewRequestNotification, CanvasSelection, SessionFilePreview } from '@monkeyai/protocol'
import { MONKEYAI_METHODS as M } from '@monkeyai/protocol/methods'
import { connect } from '@/services/acp'
import { errorMessage } from '@/shared/errors'
import { host } from '@/services/host'
import { useAuth } from '@/entities/account/store'
import { hydrateHtmlAssets } from './html-artifact'
import { compositePreview } from './composite-preview'

interface HistoryEntry { undo: CanvasOperation; redo: CanvasOperation }
type ProcessingNodes = Record<string, true>
interface ImageTask { nodeId: string; action: 'extract_layers' | 'remove_background' | 'upscale' | 'repair' | 'erase'; status: 'running' | 'failed'; progress?: CanvasMediaProgressNotification; error?: string }
const selectionSyncs = new Map<string, Promise<void>>()

function enqueueSelectionSync(sessionId: string, selection: CanvasSelection): Promise<void> {
  const task = (selectionSyncs.get(sessionId) ?? Promise.resolve()).catch(() => {}).then(async () => {
    const agent = await connect()
    await agent.request(M.designCanvasSelectionSet.name, { sessionId, ...selection })
  })
  selectionSyncs.set(sessionId, task)
  void task.finally(() => { if (selectionSyncs.get(sessionId) === task) selectionSyncs.delete(sessionId) }).catch(() => {})
  return task
}

interface CanvasViewState {
  documents: Record<string, CanvasDocument | undefined>
  loading: Record<string, boolean | undefined>
  processing: Record<string, ProcessingNodes | undefined>
  splitting: Record<string, Record<string, ImageTask> | undefined>
  split(sessionId: string, nodeId: string, retry?: boolean, action?: 'extract_layers' | 'remove_background' | 'upscale' | 'repair'): Promise<void>
  erase(sessionId: string, nodeId: string, points: Array<{ x: number; y: number }>, radius: number): Promise<void>
  errors: Record<string, string | undefined>
  selected: Record<string, CanvasSelection | undefined>
  jury: Record<string, CanvasJuryResult | undefined>
  past: Record<string, HistoryEntry[] | undefined>
  future: Record<string, HistoryEntry[] | undefined>
  importImage(sessionId: string, input: { name: string; dataUrl: string; x: number; y: number }): Promise<void>
  load(sessionId: string): Promise<void>
  apply(sessionId: string, operation: CanvasOperation): Promise<void>
  media(sessionId: string, request: Omit<CanvasMediaRequest, 'sessionId'>): Promise<void>
  undo(sessionId: string): Promise<void>
  redo(sessionId: string): Promise<void>
  select(sessionId: string, nodeIds?: string[], focusedNodeId?: string): void
  syncSelection(sessionId: string): Promise<void>
  changed(value: CanvasChangedNotification): void
  mediaProgress(value: CanvasMediaProgressNotification): void
  dismissSplitFailure(sessionId: string, nodeId: string): void
  juryChanged(value: CanvasJuryResult): void
  reset(): void
}

async function canvasPreviewSource(path: string, read: (path: string) => Promise<SessionFilePreview>): Promise<{ type: 'image' | 'html'; content: string }> {
  const preview = await read(path)
  if (preview.kind === 'html' && typeof preview.content === 'string') return { type: 'html', content: await hydrateHtmlAssets(path, preview.content, read) }
  if (preview.kind === 'image' && typeof preview.imageUrl === 'string') return { type: 'image', content: preview.imageUrl }
  throw new Error('canvas_preview_source_unavailable')
}

export async function renderCanvasPreview(value: CanvasPreviewRequestNotification): Promise<void> {
  const agent = await connect()
  try {
    const accountId = useAuth.getState().account?.id
    if (!accountId) throw new Error('account_unavailable')
    const read = (path: string) => agent.request<SessionFilePreview>(M.workspaceRead.name, { sessionId: value.sessionId, path })
    const source = value.layers?.length ? null : await canvasPreviewSource(value.path, read)
    const content = value.layers?.length
      ? await compositePreview(value, read)
      : source!.type === 'html'
        ? source!.content
        : `<!doctype html><style>html,body{margin:0;width:100%;height:100%;overflow:hidden;background:transparent}img{display:block;width:100%;height:100%;object-fit:fill}</style><img src="${source!.content}" alt="">`
    const dataUrl = await host.htmlPreview.render({ accountId, sessionId: value.sessionId }, value.path, content, value.width, value.height)
    await agent.request(M.designCanvasPreviewResolve.name, { requestId: value.requestId, dataUrl })
  } catch (error) {
    await agent.request(M.designCanvasPreviewResolve.name, { requestId: value.requestId, error: errorMessage(error) }).catch(() => {})
  }
}

const cap = (items: HistoryEntry[]) => items.slice(-80)
const processingNodes = (current: ProcessingNodes | undefined, nodeIds: string[], active: boolean): ProcessingNodes => {
  const next = { ...current }
  for (const nodeId of nodeIds) active ? next[nodeId] = true : delete next[nodeId]
  return next
}
const imageTasks = (current: Record<string, ImageTask> | undefined, nodeId: string, task?: ImageTask): Record<string, ImageTask> => {
  const next = { ...current }
  if (task) next[nodeId] = task
  else delete next[nodeId]
  return next
}

function validSelection(selection: CanvasSelection | undefined, document: CanvasDocument | undefined): CanvasSelection {
  const existing = new Set(document?.nodes.map(node => node.id) ?? [])
  const nodeIds = (selection?.nodeIds ?? []).filter(id => existing.has(id))
  const focusedNodeId = selection?.focusedNodeId
  return { nodeIds, ...(focusedNodeId && nodeIds.includes(focusedNodeId) ? { focusedNodeId } : {}) }
}

function replaceSelection(selection: CanvasSelection | undefined, replacedNodeId: string, replacementNodeId?: string): CanvasSelection | undefined {
  if (!selection?.nodeIds.includes(replacedNodeId)) return selection
  const nodeIds = selection.nodeIds.flatMap(id => id === replacedNodeId ? replacementNodeId ? [replacementNodeId] : [] : [id])
  const focusedNodeId = selection.focusedNodeId === replacedNodeId ? replacementNodeId : selection.focusedNodeId
  return { nodeIds, ...(focusedNodeId && nodeIds.includes(focusedNodeId) ? { focusedNodeId } : {}) }
}

function mergeMediaDocument(current: CanvasDocument | undefined, result: CanvasMediaResponse, replacedNodeId?: string): CanvasDocument {
  if (!current || current.id !== result.document.id) return result.document
  const affected = new Set(result.nodeIds)
  if (replacedNodeId) affected.add(replacedNodeId)
  const created = result.document.nodes.filter(node => result.nodeIds.includes(node.id))
  return { ...current, nodes: [...current.nodes.filter(node => !affected.has(node.id)), ...created], updatedAt: Math.max(current.updatedAt, result.document.updatedAt) }
}

export const useDesignCanvas = create<CanvasViewState>((set, get) => ({
  documents: {}, loading: {}, processing: {}, splitting: {}, errors: {}, selected: {}, jury: {}, past: {}, future: {},
  load: async (sessionId) => {
    set(state => ({ loading: { ...state.loading, [sessionId]: true }, errors: { ...state.errors, [sessionId]: undefined } }))
    try {
      const agent = await connect()
      const result = await agent.request<{ document: CanvasDocument }>(M.designCanvasGet.name, { sessionId })
      set(state => ({ documents: { ...state.documents, [sessionId]: result.document }, loading: { ...state.loading, [sessionId]: false } }))
    } catch (error) {
      set(state => ({ loading: { ...state.loading, [sessionId]: false }, errors: { ...state.errors, [sessionId]: errorMessage(error) } }))
    }
  },
  apply: async (sessionId, operation) => {
    const before = get().documents[sessionId]
    const undo = before ? inverse(before, operation) : undefined
    const agent = await connect()
    const result = await agent.request<{ document: CanvasDocument }>(M.designCanvasApply.name, { sessionId, operation })
    set(state => ({
      documents: { ...state.documents, [sessionId]: result.document }, errors: { ...state.errors, [sessionId]: undefined },
      ...(undo ? { past: { ...state.past, [sessionId]: cap([...(state.past[sessionId] ?? []), { undo, redo: operation }]) }, future: { ...state.future, [sessionId]: [] } } : {}),
    }))
  },
  importImage: async (sessionId, input) => {
    const agent = await connect()
    const result = await agent.request<CanvasMediaResponse>(M.designCanvasImportImage.name, { sessionId, ...input })
    const nodes = result.document.nodes.filter(node => result.nodeIds.includes(node.id))
    const entry: HistoryEntry = {
      undo: { type: 'node.batch', operations: nodes.map(node => ({ type: 'node.delete', nodeId: node.id })) },
      redo: { type: 'node.batch', operations: nodes.map(node => ({ type: 'node.create', node })) },
    }
    set(state => ({ documents: { ...state.documents, [sessionId]: result.document }, past: { ...state.past, [sessionId]: cap([...(state.past[sessionId] ?? []), entry]) }, future: { ...state.future, [sessionId]: [] } }))
    const focused = result.nodeIds.at(-1)
    get().select(sessionId, focused ? [focused] : [], focused)
  },
  split: async (sessionId, nodeId, retry = false, action = 'extract_layers') => {
    if (get().processing[sessionId]?.[nodeId]) return
    const document = get().documents[sessionId]
    const source = document?.nodes.find(node => node.id === nodeId)
    if (!source || source.type !== 'image' || source.locked) return
    const actionTitle = action === 'remove_background' ? '抠图' : action === 'upscale' ? '高清' : action === 'repair' ? '修复' : '分层'
    const copy = retry ? source : { ...source, layerGroupId: undefined, layerKind: undefined, id: crypto.randomUUID(), title: `${source.title ?? '图片'} · ${actionTitle}副本`, x: source.x + source.width + 40, zIndex: Math.max(0, ...document!.nodes.map(node => node.zIndex)) + 1 }
    const task: ImageTask = { nodeId: copy.id, action, status: 'running', ...(action === 'extract_layers' ? { progress: { sessionId, nodeId: copy.id, stage: 'identifying' as const } } : {}) }
    set(state => ({
      processing: { ...state.processing, [sessionId]: processingNodes(state.processing[sessionId], [source.id, copy.id], true) },
      splitting: { ...state.splitting, [sessionId]: imageTasks(state.splitting[sessionId], copy.id, task) },
    }))
    try {
      if (!retry) await get().apply(sessionId, { type: 'node.create', node: copy })
      get().select(sessionId, [copy.id], copy.id)
      await get().media(sessionId, { nodeId: copy.id, action, replaceNodeId: copy.id })
      set(state => ({
        processing: { ...state.processing, [sessionId]: processingNodes(state.processing[sessionId], [source.id, copy.id], false) },
        splitting: { ...state.splitting, [sessionId]: imageTasks(state.splitting[sessionId], copy.id) },
      }))
    } catch (error) {
      set(state => ({
        processing: { ...state.processing, [sessionId]: processingNodes(state.processing[sessionId], [source.id, copy.id], false) },
        errors: { ...state.errors, [sessionId]: errorMessage(error) },
        splitting: { ...state.splitting, [sessionId]: imageTasks(state.splitting[sessionId], copy.id, { nodeId: copy.id, action, status: 'failed', error: errorMessage(error) }) },
      }))
      throw error
    }
  },
  erase: async (sessionId, nodeId, points, radius) => {
    if (get().processing[sessionId]?.[nodeId]) return
    const document = get().documents[sessionId]
    const source = document?.nodes.find(node => node.id === nodeId)
    if (!source || source.type !== 'image' || source.locked) return
    const copy = { ...source, layerGroupId: undefined, layerKind: undefined, id: crypto.randomUUID(), title: `${source.title ?? '图片'} · 消除副本`, x: source.x + source.width + 40, zIndex: Math.max(0, ...document!.nodes.map(node => node.zIndex)) + 1 }
    set(state => ({
      processing: { ...state.processing, [sessionId]: processingNodes(state.processing[sessionId], [source.id, copy.id], true) },
      splitting: { ...state.splitting, [sessionId]: imageTasks(state.splitting[sessionId], copy.id, { nodeId: copy.id, action: 'erase', status: 'running' }) },
    }))
    try {
      await get().apply(sessionId, { type: 'node.create', node: copy })
      get().select(sessionId, [copy.id], copy.id)
      await get().media(sessionId, { nodeId: source.id, action: 'erase', points, radius, replaceNodeId: copy.id })
      set(state => ({
        processing: { ...state.processing, [sessionId]: processingNodes(state.processing[sessionId], [source.id, copy.id], false) },
        splitting: { ...state.splitting, [sessionId]: imageTasks(state.splitting[sessionId], copy.id) },
      }))
    } catch (error) {
      set(state => ({
        processing: { ...state.processing, [sessionId]: processingNodes(state.processing[sessionId], [source.id, copy.id], false) },
        errors: { ...state.errors, [sessionId]: errorMessage(error) },
        splitting: { ...state.splitting, [sessionId]: imageTasks(state.splitting[sessionId], copy.id, { nodeId: copy.id, action: 'erase', status: 'failed', error: errorMessage(error) }) },
      }))
      throw error
    }
  },
  media: async (sessionId, request) => {
    const replaced = request.replaceNodeId ? get().documents[sessionId]?.nodes.find(node => node.id === request.replaceNodeId) : undefined
    const processingNodeId = request.replaceNodeId ?? request.nodeId
    set(state => ({ processing: { ...state.processing, [sessionId]: processingNodes(state.processing[sessionId], [processingNodeId], true) }, errors: { ...state.errors, [sessionId]: undefined } }))
    try {
      const agent = await connect()
      const result = await agent.request<CanvasMediaResponse>(M.designCanvasMedia.name, { sessionId, ...request })
      const created = result.document.nodes.filter(node => result.nodeIds.includes(node.id))
      const undo: CanvasOperation = { type: 'node.batch', operations: [...created.map(node => ({ type: 'node.delete' as const, nodeId: node.id })), ...(replaced ? [{ type: 'node.create' as const, node: replaced }] : [])] }
      const redo: CanvasOperation = { type: 'node.batch', operations: [...(replaced ? [{ type: 'node.delete' as const, nodeId: replaced.id }] : []), ...created.map(node => ({ type: 'node.create' as const, node }))] }
      const nextSelection = replaceSelection(get().selected[sessionId], processingNodeId, result.nodeIds.at(-1))
      set(state => ({
        documents: { ...state.documents, [sessionId]: mergeMediaDocument(state.documents[sessionId], result, request.replaceNodeId) },
        selected: { ...state.selected, [sessionId]: nextSelection },
        processing: { ...state.processing, [sessionId]: processingNodes(state.processing[sessionId], [processingNodeId], false) },
        past: { ...state.past, [sessionId]: cap([...(state.past[sessionId] ?? []), { undo, redo }]) }, future: { ...state.future, [sessionId]: [] },
      }))
      if (nextSelection) get().select(sessionId, nextSelection.nodeIds, nextSelection.focusedNodeId)
    } catch (error) {
      set(state => ({ processing: { ...state.processing, [sessionId]: processingNodes(state.processing[sessionId], [processingNodeId], false) }, errors: { ...state.errors, [sessionId]: errorMessage(error) } }))
      throw error
    }
  },
  undo: async (sessionId) => {
    if (Object.keys(get().processing[sessionId] ?? {}).length) return
    const entry = get().past[sessionId]?.at(-1)
    if (!entry) return
    const agent = await connect()
    const result = await agent.request<{ document: CanvasDocument }>(M.designCanvasApply.name, { sessionId, operation: entry.undo })
    set(state => ({ documents: { ...state.documents, [sessionId]: result.document }, past: { ...state.past, [sessionId]: (state.past[sessionId] ?? []).slice(0, -1) }, future: { ...state.future, [sessionId]: [...(state.future[sessionId] ?? []), entry] } }))
  },
  redo: async (sessionId) => {
    if (Object.keys(get().processing[sessionId] ?? {}).length) return
    const entry = get().future[sessionId]?.at(-1)
    if (!entry) return
    const agent = await connect()
    const result = await agent.request<{ document: CanvasDocument }>(M.designCanvasApply.name, { sessionId, operation: entry.redo })
    set(state => ({ documents: { ...state.documents, [sessionId]: result.document }, future: { ...state.future, [sessionId]: (state.future[sessionId] ?? []).slice(0, -1) }, past: { ...state.past, [sessionId]: [...(state.past[sessionId] ?? []), entry] } }))
  },
  select: (sessionId, nodeIds = [], focusedNodeId) => {
    const selection = { nodeIds: [...new Set(nodeIds)], ...(focusedNodeId && nodeIds.includes(focusedNodeId) ? { focusedNodeId } : {}) }
    set(state => ({ selected: { ...state.selected, [sessionId]: selection } }))
    void enqueueSelectionSync(sessionId, selection).catch(() => {})
  },
  syncSelection: async (sessionId) => {
    const state = get()
    const selection = state.documents[sessionId]
      ? validSelection(state.selected[sessionId], state.documents[sessionId])
      : state.selected[sessionId] ?? { nodeIds: [] }
    if (state.documents[sessionId]) set(current => ({ selected: { ...current.selected, [sessionId]: selection } }))
    await enqueueSelectionSync(sessionId, selection)
  },
  changed: ({ sessionId, document, operation }) => {
    const operations = operation.type === 'node.batch' ? operation.operations : [operation]
    const composite = operations.find(item => item.type === 'node.create' && item.node.type === 'image' && item.node.title === '合成海报')
    const nodeId = composite?.type === 'node.create' ? composite.node.id : undefined
    set(state => ({
      documents: { ...state.documents, [sessionId]: document },
      selected: { ...state.selected, [sessionId]: nodeId ? { nodeIds: [nodeId], focusedNodeId: nodeId } : validSelection(state.selected[sessionId], document) },
    }))
    if (nodeId) void enqueueSelectionSync(sessionId, { nodeIds: [nodeId], focusedNodeId: nodeId }).catch(() => {})
  },
  mediaProgress: (value) => set(state => {
    const current = state.splitting[value.sessionId]?.[value.nodeId]
    if (!current || current.status !== 'running' || current.action !== 'extract_layers' || current.nodeId !== value.nodeId) return state
    return { splitting: { ...state.splitting, [value.sessionId]: imageTasks(state.splitting[value.sessionId], value.nodeId, { ...current, progress: value }) } }
  }),
  dismissSplitFailure: (sessionId, nodeId) => set(state => state.splitting[sessionId]?.[nodeId] ? {
    splitting: { ...state.splitting, [sessionId]: imageTasks(state.splitting[sessionId], nodeId) },
    errors: { ...state.errors, [sessionId]: undefined },
  } : state),
  juryChanged: (value) => set(state => ({ jury: { ...state.jury, [value.sessionId]: value } })),
  reset: () => set({ documents: {}, loading: {}, processing: {}, splitting: {}, errors: {}, selected: {}, jury: {}, past: {}, future: {} }),
}))

function inverse(document: CanvasDocument, operation: CanvasOperation): CanvasOperation | undefined {
  if (operation.type === 'node.batch') {
    const operations: Exclude<CanvasOperation, { type: 'node.batch' }>[] = []
    let current = document
    for (const item of operation.operations) {
      const value = inverse(current, item)
      if (!value || value.type === 'node.batch') return undefined
      operations.unshift(value)
      current = simulate(current, item)
    }
    return { type: 'node.batch', operations }
  }
  if (operation.type === 'node.create') return { type: 'node.delete', nodeId: operation.node.id }
  const node = document.nodes.find(item => item.id === operation.nodeId)
  if (!node) return undefined
  if (operation.type === 'node.delete') return { type: 'node.create', node }
  if (operation.type === 'node.move') return { type: 'node.move', nodeId: node.id, x: node.x, y: node.y }
  if (operation.type === 'node.resize') return { type: 'node.resize', nodeId: node.id, width: node.width, height: node.height }
  if (operation.type === 'node.reorder') return { type: 'node.reorder', nodeId: node.id, zIndex: node.zIndex }
  const patch = Object.fromEntries(Object.keys(operation.patch).filter(key => key !== 'type').map(key => [key, (node as unknown as Record<string, unknown>)[key] ?? null]))
  return { type: 'node.update', nodeId: node.id, patch: { type: node.type, ...patch } as never }
}

function simulate(document: CanvasDocument, operation: Exclude<CanvasOperation, { type: 'node.batch' }>): CanvasDocument {
  if (operation.type === 'node.create') return { ...document, nodes: [...document.nodes, operation.node] }
  if (operation.type === 'node.delete') return { ...document, nodes: document.nodes.filter(node => node.id !== operation.nodeId) }
  return { ...document, nodes: document.nodes.map(node => node.id !== operation.nodeId ? node : updateNode(node, operation)) }
}
function updateNode(node: CanvasNode, operation: Exclude<CanvasOperation, { type: 'node.batch' | 'node.create' | 'node.delete' }>): CanvasNode {
  if (operation.type === 'node.move') return { ...node, x: operation.x, y: operation.y }
  if (operation.type === 'node.resize') return { ...node, width: operation.width, height: operation.height }
  if (operation.type === 'node.reorder') return { ...node, zIndex: operation.zIndex }
  return { ...node, ...operation.patch } as CanvasNode
}
