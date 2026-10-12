import { create } from 'zustand'
import { DESIGN_MEDIA_STAGES, type CanvasChangedNotification, type CanvasDocument, type CanvasJuryResult, type CanvasMediaProgressNotification, type CanvasMediaRequest, type CanvasMediaResponse, type CanvasNode, type CanvasOperation, type CanvasSelection, type ImageCanvasNode, type MediaProjectCanvasNode, type MediaProjectKind } from '@monkeyai/protocol'
import { designCall, DESIGN_MEDIA_TIMEOUT_MS } from '@/services/design'
import { errorMessage } from '@/shared/errors'

// 画布视图：文档、选区、撤销重做与媒体处理的进行状态。读写都经设计能力（services/design）；
// 别的窗口或 Agent 的改动经设计能力的通知进来（changed、juryChanged）；通知流断过时由 resync 补读。

interface HistoryEntry { undo: CanvasOperation; redo: CanvasOperation }
type ProcessingNodes = Record<string, true>
interface ImageTask { nodeId: string; action: 'extract_layers' | 'remove_background' | 'upscale' | 'repair' | 'erase'; status: 'running' | 'failed'; progress?: CanvasMediaProgressNotification; error?: string; prompt?: string }
const selectionSyncs = new Map<string, Promise<void>>()
interface PendingApply { id: number; operation: CanvasOperation }
// Keep pointer-release order over the async transport while replaying newer local previews over responses and notifications.
const pendingApplies = new Map<string, PendingApply[]>()
const applyQueues = new Map<string, Promise<void>>()
let nextApplyId = 0

function enqueueSelectionSync(sessionId: string, selection: CanvasSelection): Promise<void> {
  const task = (selectionSyncs.get(sessionId) ?? Promise.resolve()).catch(() => {}).then(async () => {
    await designCall('canvas_select', { sessionId, ...selection })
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
  split(sessionId: string, nodeId: string, retry?: boolean, action?: 'extract_layers' | 'remove_background' | 'upscale' | 'repair', prompt?: string): Promise<void>
  erase(sessionId: string, nodeId: string, strokes: Array<{ points: Array<{ x: number; y: number }>; radius: number }>): Promise<void>
  errors: Record<string, string | undefined>
  selected: Record<string, CanvasSelection | undefined>
  jury: Record<string, CanvasJuryResult | undefined>
  past: Record<string, HistoryEntry[] | undefined>
  future: Record<string, HistoryEntry[] | undefined>
  importImage(sessionId: string, input: { name: string; dataUrl: string; x: number; y: number }): Promise<void>
  importVideo(sessionId: string, input: { name: string; dataUrl: string; x: number; y: number; width: number; height: number; durationMs: number }): Promise<void>
  importAudio(sessionId: string, input: { name: string; dataUrl: string; x: number; y: number; durationMs: number }): Promise<void>
  appendMediaProject(sessionId: string, input: { nodeId: string; kind: 'video' | 'audio'; name: string; dataUrl: string; durationMs: number }): Promise<void>
  appendVideoImage(sessionId: string, input: { nodeId: string; name: string; dataUrl: string; durationMs?: number }): Promise<void>
  expandGifTimeline(sessionId: string, input: { nodeId: string; startMs?: number }): Promise<{ frameCount: number; originalFrameCount: number; durationMs: number; sampled: boolean }>
  createImage(sessionId: string, input: { x: number; y: number; width: number; height: number }): Promise<string | undefined>
  createVideo(sessionId: string, input: { x: number; y: number; width: number; height: number }): Promise<string | undefined>
  createMediaProject(sessionId: string, input: { projectKind: MediaProjectKind; x: number; y: number; width: number; height: number }): Promise<string | undefined>
  createText(sessionId: string, input: { x: number; y: number; width: number; height: number }): Promise<string | undefined>
  createHtml(sessionId: string, input: { x: number; y: number; width: number; height: number }): Promise<string | undefined>
  load(sessionId: string): Promise<void>
  /**
   * 通知流断开又接上后补读：读过的画布换成设计能力手里的最新版（读的同时到了更新的就不动），
   * 再把界面的选区交回去（设计能力重启过就没有了）；上次没读成的重新读
   */
  resync(sessionId: string): Promise<void>
  apply(sessionId: string, operation: CanvasOperation): Promise<void>
  duplicate(sessionId: string, nodeIds: string[]): Promise<void>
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
      const result = await designCall<{ document: CanvasDocument }>('canvas_get', { sessionId })
      set(state => ({ documents: { ...state.documents, [sessionId]: result.document }, loading: { ...state.loading, [sessionId]: false } }))
    } catch (error) {
      set(state => ({ loading: { ...state.loading, [sessionId]: false }, errors: { ...state.errors, [sessionId]: errorMessage(error) } }))
    }
  },
  resync: async (sessionId) => {
    const state = get()
    if (!state.documents[sessionId]) {
      // 没读成的（打开页面时设计能力还没起来）重新读；没读过、正在读的交给画布页面自己的 load
      if (state.errors[sessionId] !== undefined && !state.loading[sessionId]) await get().load(sessionId)
      return
    }
    const result = await designCall<{ document: CanvasDocument }>('canvas_get', { sessionId })
    set(current => {
      const known = current.documents[sessionId]
      // 读的这段时间账号换过（store 清空）就不写；本地改动或推来的通知已经带回同一份或更新的画布，也不拿它盖掉
      if (!known) return current
      if (known.id === result.document.id && result.document.updatedAt <= known.updatedAt) return current
      return { documents: { ...current.documents, [sessionId]: result.document }, errors: { ...current.errors, [sessionId]: undefined } }
    })
    await get().syncSelection(sessionId)
  },
  apply: async (sessionId, operation) => {
    const before = get().documents[sessionId]
    const undo = before ? inverse(before, operation) : undefined
    const pending: PendingApply = { id: ++nextApplyId, operation }
    pendingApplies.set(sessionId, [...(pendingApplies.get(sessionId) ?? []), pending])
    if (before) set(state => ({ documents: { ...state.documents, [sessionId]: applyLocally(before, operation) } }))

    const previous = applyQueues.get(sessionId) ?? Promise.resolve()
    const task = previous.catch(() => {}).then(async () => {
      try {
        const result = await designCall<{ document: CanvasDocument }>('canvas_apply', { sessionId, operation })
        removePendingApply(sessionId, pending.id)
        set(state => ({
          documents: { ...state.documents, [sessionId]: applyPending(sessionId, result.document) }, errors: { ...state.errors, [sessionId]: undefined },
          ...(undo ? { past: { ...state.past, [sessionId]: cap([...(state.past[sessionId] ?? []), { undo, redo: operation }]) }, future: { ...state.future, [sessionId]: [] } } : {}),
        }))
      } catch (error) {
        removePendingApply(sessionId, pending.id)
        try {
          const result = await designCall<{ document: CanvasDocument }>('canvas_get', { sessionId })
          set(state => ({ documents: { ...state.documents, [sessionId]: applyPending(sessionId, result.document) } }))
        } catch {
          if (!(pendingApplies.get(sessionId)?.length) && before) set(state => ({ documents: { ...state.documents, [sessionId]: before } }))
        }
        throw error
      }
    })
    applyQueues.set(sessionId, task)
    try { await task } finally { if (applyQueues.get(sessionId) === task) applyQueues.delete(sessionId) }
  },
  duplicate: async (sessionId, nodeIds) => {
    const result = await designCall<CanvasMediaResponse>('canvas_duplicate', { sessionId, nodeIds })
    const nodes = result.document.nodes.filter(node => result.nodeIds.includes(node.id))
    const entry: HistoryEntry = {
      undo: { type: 'node.batch', operations: nodes.map(node => ({ type: 'node.delete', nodeId: node.id })) },
      redo: { type: 'node.batch', operations: nodes.map(node => ({ type: 'node.create', node })) },
    }
    set(state => ({ documents: { ...state.documents, [sessionId]: result.document }, past: { ...state.past, [sessionId]: cap([...(state.past[sessionId] ?? []), entry]) }, future: { ...state.future, [sessionId]: [] } }))
    const focused = result.nodeIds.at(-1)
    get().select(sessionId, result.nodeIds, focused)
  },
  importImage: async (sessionId, input) => {
    const result = await designCall<CanvasMediaResponse>('canvas_import_image', { sessionId, ...input })
    const nodes = result.document.nodes.filter(node => result.nodeIds.includes(node.id))
    const entry: HistoryEntry = {
      undo: { type: 'node.batch', operations: nodes.map(node => ({ type: 'node.delete', nodeId: node.id })) },
      redo: { type: 'node.batch', operations: nodes.map(node => ({ type: 'node.create', node })) },
    }
    set(state => ({ documents: { ...state.documents, [sessionId]: result.document }, past: { ...state.past, [sessionId]: cap([...(state.past[sessionId] ?? []), entry]) }, future: { ...state.future, [sessionId]: [] } }))
    const focused = result.nodeIds.at(-1)
    get().select(sessionId, focused ? [focused] : [], focused)
  },
  importVideo: async (sessionId, input) => {
    const result = await designCall<CanvasMediaResponse>('canvas_import_video', { sessionId, ...input })
    const nodes = result.document.nodes.filter(node => result.nodeIds.includes(node.id))
    const entry: HistoryEntry = {
      undo: { type: 'node.batch', operations: nodes.map(node => ({ type: 'node.delete', nodeId: node.id })) },
      redo: { type: 'node.batch', operations: nodes.map(node => ({ type: 'node.create', node })) },
    }
    set(state => ({ documents: { ...state.documents, [sessionId]: result.document }, past: { ...state.past, [sessionId]: cap([...(state.past[sessionId] ?? []), entry]) }, future: { ...state.future, [sessionId]: [] } }))
    const focused = result.nodeIds.at(-1)
    get().select(sessionId, focused ? [focused] : [], focused)
  },
  importAudio: async (sessionId, input) => {
    const result = await designCall<CanvasMediaResponse>('canvas_import_audio', { sessionId, ...input })
    const nodes = result.document.nodes.filter(node => result.nodeIds.includes(node.id))
    const entry: HistoryEntry = {
      undo: { type: 'node.batch', operations: nodes.map(node => ({ type: 'node.delete', nodeId: node.id })) },
      redo: { type: 'node.batch', operations: nodes.map(node => ({ type: 'node.create', node })) },
    }
    set(state => ({ documents: { ...state.documents, [sessionId]: result.document }, past: { ...state.past, [sessionId]: cap([...(state.past[sessionId] ?? []), entry]) }, future: { ...state.future, [sessionId]: [] } }))
    const focused = result.nodeIds.at(-1)
    get().select(sessionId, focused ? [focused] : [], focused)
  },
  appendMediaProject: async (sessionId, input) => {
    const before = get().documents[sessionId]?.nodes.find((node): node is MediaProjectCanvasNode => node.id === input.nodeId && node.type === 'media-project')
    const result = await designCall<CanvasMediaResponse>('canvas_append_media_project', { sessionId, ...input })
    const after = result.document.nodes.find((node): node is MediaProjectCanvasNode => node.id === input.nodeId && node.type === 'media-project')
    const entry: HistoryEntry | undefined = before && after ? {
      undo: { type: 'node.update', nodeId: input.nodeId, patch: { type: 'media-project', tracks: before.tracks, durationMs: before.durationMs } },
      redo: { type: 'node.update', nodeId: input.nodeId, patch: { type: 'media-project', tracks: after.tracks, durationMs: after.durationMs } },
    } : undefined
    set(state => ({ documents: { ...state.documents, [sessionId]: result.document }, ...(entry ? { past: { ...state.past, [sessionId]: cap([...(state.past[sessionId] ?? []), entry]) } } : {}), future: { ...state.future, [sessionId]: [] } }))
    get().select(sessionId, [input.nodeId], input.nodeId)
  },
  appendVideoImage: async (sessionId, input) => {
    const result = await designCall<CanvasMediaResponse>('canvas_append_video_image', { sessionId, ...input })
    set(state => ({ documents: { ...state.documents, [sessionId]: result.document }, future: { ...state.future, [sessionId]: [] } }))
    get().select(sessionId, [input.nodeId], input.nodeId)
  },
  expandGifTimeline: async (sessionId, input) => {
    const result = await designCall<CanvasMediaResponse & { frameCount: number; originalFrameCount: number; durationMs: number; sampled: boolean }>('canvas_expand_gif_timeline', { sessionId, ...input })
    const nodes = result.document.nodes.filter(node => result.nodeIds.includes(node.id))
    const entry: HistoryEntry = {
      undo: { type: 'node.batch', operations: nodes.map(node => ({ type: 'node.delete', nodeId: node.id })) },
      redo: { type: 'node.batch', operations: nodes.map(node => ({ type: 'node.create', node })) },
    }
    set(state => ({ documents: { ...state.documents, [sessionId]: result.document }, past: { ...state.past, [sessionId]: cap([...(state.past[sessionId] ?? []), entry]) }, future: { ...state.future, [sessionId]: [] } }))
    const focused = result.nodeIds.at(-1)
    get().select(sessionId, focused ? [focused] : [], focused)
    return { frameCount: result.frameCount, originalFrameCount: result.originalFrameCount, durationMs: result.durationMs, sampled: result.sampled }
  },
  createImage: async (sessionId, input) => {
    const result = await designCall<CanvasMediaResponse>('canvas_create_image', { sessionId, ...input })
    const nodes = result.document.nodes.filter(node => result.nodeIds.includes(node.id))
    const entry: HistoryEntry = {
      undo: { type: 'node.batch', operations: nodes.map(node => ({ type: 'node.delete', nodeId: node.id })) },
      redo: { type: 'node.batch', operations: nodes.map(node => ({ type: 'node.create', node })) },
    }
    set(state => ({ documents: { ...state.documents, [sessionId]: result.document }, past: { ...state.past, [sessionId]: cap([...(state.past[sessionId] ?? []), entry]) }, future: { ...state.future, [sessionId]: [] } }))
    const focused = result.nodeIds.at(-1)
    get().select(sessionId, focused ? [focused] : [], focused)
    return focused
  },
  createVideo: async (sessionId, input) => {
    const result = await designCall<CanvasMediaResponse>('canvas_create_video', { sessionId, ...input })
    const nodes = result.document.nodes.filter(node => result.nodeIds.includes(node.id))
    const entry: HistoryEntry = {
      undo: { type: 'node.batch', operations: nodes.map(node => ({ type: 'node.delete', nodeId: node.id })) },
      redo: { type: 'node.batch', operations: nodes.map(node => ({ type: 'node.create', node })) },
    }
    set(state => ({ documents: { ...state.documents, [sessionId]: result.document }, past: { ...state.past, [sessionId]: cap([...(state.past[sessionId] ?? []), entry]) }, future: { ...state.future, [sessionId]: [] } }))
    const focused = result.nodeIds.at(-1)
    get().select(sessionId, focused ? [focused] : [], focused)
    return focused
  },
  createMediaProject: async (sessionId, input) => {
    const result = await designCall<CanvasMediaResponse>('canvas_create_media_project', { sessionId, ...input })
    const nodes = result.document.nodes.filter(node => result.nodeIds.includes(node.id))
    const entry: HistoryEntry = { undo: { type: 'node.batch', operations: nodes.map(node => ({ type: 'node.delete', nodeId: node.id })) }, redo: { type: 'node.batch', operations: nodes.map(node => ({ type: 'node.create', node })) } }
    set(state => ({ documents: { ...state.documents, [sessionId]: result.document }, past: { ...state.past, [sessionId]: cap([...(state.past[sessionId] ?? []), entry]) }, future: { ...state.future, [sessionId]: [] } }))
    const focused = result.nodeIds.at(-1)
    get().select(sessionId, focused ? [focused] : [], focused)
    return focused
  },
  createText: async (sessionId, input) => {
    const result = await designCall<CanvasMediaResponse>('canvas_create_text', { sessionId, ...input })
    const nodes = result.document.nodes.filter(node => result.nodeIds.includes(node.id))
    const entry: HistoryEntry = { undo: { type: 'node.batch', operations: nodes.map(node => ({ type: 'node.delete', nodeId: node.id })) }, redo: { type: 'node.batch', operations: nodes.map(node => ({ type: 'node.create', node })) } }
    set(state => ({ documents: { ...state.documents, [sessionId]: result.document }, past: { ...state.past, [sessionId]: cap([...(state.past[sessionId] ?? []), entry]) }, future: { ...state.future, [sessionId]: [] } }))
    const focused = result.nodeIds.at(-1)
    get().select(sessionId, focused ? [focused] : [], focused)
    return focused
  },
  createHtml: async (sessionId, input) => {
    const result = await designCall<CanvasMediaResponse>('canvas_create_html', { sessionId, ...input })
    const nodes = result.document.nodes.filter(node => result.nodeIds.includes(node.id))
    const entry: HistoryEntry = {
      undo: { type: 'node.batch', operations: nodes.map(node => ({ type: 'node.delete', nodeId: node.id })) },
      redo: { type: 'node.batch', operations: nodes.map(node => ({ type: 'node.create', node })) },
    }
    set(state => ({ documents: { ...state.documents, [sessionId]: result.document }, past: { ...state.past, [sessionId]: cap([...(state.past[sessionId] ?? []), entry]) }, future: { ...state.future, [sessionId]: [] } }))
    const focused = result.nodeIds.at(-1)
    get().select(sessionId, focused ? [focused] : [], focused)
    return focused
  },
  split: async (sessionId, nodeId, retry = false, action = 'extract_layers', prompt?: string) => {
    if (get().processing[sessionId]?.[nodeId]) return
    const document = get().documents[sessionId]
    const source = document?.nodes.find(node => node.id === nodeId)
    const legacyPoster = source?.type === 'html' && action === 'extract_layers' && Boolean(source.preview)
    if (!source || source.locked || (source.type !== 'image' && !legacyPoster)) return
    const subject = prompt?.trim().slice(0, 2_000)
    const actionTitle = action === 'remove_background' ? '消除背景' : action === 'upscale' ? '高清' : action === 'repair' ? '修复' : '分层'
    const copy: ImageCanvasNode = retry && source.type === 'image' ? source : source.type === 'image'
      ? { ...source, layerGroupId: undefined, layerKind: undefined, id: crypto.randomUUID(), title: `${source.title ?? '图片'} · ${actionTitle}副本`, x: source.x + source.width + 40, zIndex: Math.max(0, ...document!.nodes.map(node => node.zIndex)) + 1 }
      : { id: crypto.randomUUID(), type: 'image', source: source.preview!, title: `${source.title ?? '海报'} · 分层副本`, x: source.x + source.width + 40, y: source.y, width: source.width, height: source.height, zIndex: Math.max(0, ...document!.nodes.map(node => node.zIndex)) + 1 }
    const task: ImageTask = { nodeId: copy.id, action, status: 'running', ...(subject ? { prompt: subject } : {}), ...(action === 'extract_layers' ? { progress: { sessionId, nodeId: copy.id, stage: 'identifying' as const } } : {}) }
    set(state => ({
      processing: { ...state.processing, [sessionId]: processingNodes(state.processing[sessionId], [source.id, copy.id], true) },
      splitting: { ...state.splitting, [sessionId]: imageTasks(state.splitting[sessionId], copy.id, task) },
    }))
    try {
      if (!retry) await get().apply(sessionId, { type: 'node.create', node: copy })
      get().select(sessionId, [copy.id], copy.id)
      await get().media(sessionId, { nodeId: copy.id, action, replaceNodeId: copy.id, ...(subject ? { prompt: subject } : {}) })
      set(state => ({
        processing: { ...state.processing, [sessionId]: processingNodes(state.processing[sessionId], [source.id, copy.id], false) },
        splitting: { ...state.splitting, [sessionId]: imageTasks(state.splitting[sessionId], copy.id) },
      }))
    } catch (error) {
      set(state => ({
        processing: { ...state.processing, [sessionId]: processingNodes(state.processing[sessionId], [source.id, copy.id], false) },
        errors: { ...state.errors, [sessionId]: errorMessage(error) },
        splitting: { ...state.splitting, [sessionId]: imageTasks(state.splitting[sessionId], copy.id, { nodeId: copy.id, action, status: 'failed', error: errorMessage(error), ...(subject ? { prompt: subject } : {}) }) },
      }))
      throw error
    }
  },
  erase: async (sessionId, nodeId, strokes) => {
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
      await get().media(sessionId, { nodeId: source.id, action: 'erase', strokes, replaceNodeId: copy.id })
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
      // 分层的阶段经 MCP 进度报来：message 是阶段名，progress/total 是第几层/共几层；消除背景也报阶段，只是没有数量
      const reportsStages = request.action === 'extract_layers' || request.action === 'remove_background'
      const onprogress = reportsStages ? ({ progress, total, message }: { progress: number; total?: number; message?: string }) => {
        const stage = DESIGN_MEDIA_STAGES.find(item => item === message)
        if (stage) get().mediaProgress({ sessionId, nodeId: request.nodeId, stage, ...(progress ? { current: progress } : {}), ...(total ? { total } : {}) })
      } : undefined
      const result = await designCall<CanvasMediaResponse>('canvas_media', { sessionId, ...request }, { timeout: DESIGN_MEDIA_TIMEOUT_MS, ...(onprogress ? { onprogress } : {}) })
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
    const result = await designCall<{ document: CanvasDocument }>('canvas_apply', { sessionId, operation: entry.undo })
    set(state => ({ documents: { ...state.documents, [sessionId]: result.document }, past: { ...state.past, [sessionId]: (state.past[sessionId] ?? []).slice(0, -1) }, future: { ...state.future, [sessionId]: [...(state.future[sessionId] ?? []), entry] } }))
  },
  redo: async (sessionId) => {
    if (Object.keys(get().processing[sessionId] ?? {}).length) return
    const entry = get().future[sessionId]?.at(-1)
    if (!entry) return
    const result = await designCall<{ document: CanvasDocument }>('canvas_apply', { sessionId, operation: entry.redo })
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
    const nextDocument = applyPending(sessionId, document)
    set(state => ({
      documents: { ...state.documents, [sessionId]: nextDocument },
      selected: { ...state.selected, [sessionId]: nodeId ? { nodeIds: [nodeId], focusedNodeId: nodeId } : validSelection(state.selected[sessionId], nextDocument) },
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
  reset: () => {
    pendingApplies.clear()
    applyQueues.clear()
    set({ documents: {}, loading: {}, processing: {}, splitting: {}, errors: {}, selected: {}, jury: {}, past: {}, future: {} })
  },
}))

function removePendingApply(sessionId: string, id: number): void {
  const next = (pendingApplies.get(sessionId) ?? []).filter(item => item.id !== id)
  if (next.length) pendingApplies.set(sessionId, next)
  else pendingApplies.delete(sessionId)
}

function applyPending(sessionId: string, document: CanvasDocument): CanvasDocument {
  return (pendingApplies.get(sessionId) ?? []).reduce((current, pending) => applyLocally(current, pending.operation), document)
}

function applyLocally(document: CanvasDocument, operation: CanvasOperation): CanvasDocument {
  if (operation.type === 'node.batch') return operation.operations.reduce(simulate, document)
  return simulate(document, operation)
}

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
  if (operation.type === 'node.create') return { ...document, nodes: [...document.nodes.filter(node => node.id !== operation.node.id), operation.node] }
  if (operation.type === 'node.delete') return { ...document, nodes: document.nodes.filter(node => node.id !== operation.nodeId) }
  return { ...document, nodes: document.nodes.map(node => node.id !== operation.nodeId ? node : updateNode(node, operation)) }
}
function updateNode(node: CanvasNode, operation: Exclude<CanvasOperation, { type: 'node.batch' | 'node.create' | 'node.delete' }>): CanvasNode {
  if (operation.type === 'node.move') return { ...node, x: operation.x, y: operation.y }
  if (operation.type === 'node.resize') return { ...node, width: operation.width, height: operation.height }
  if (operation.type === 'node.reorder') return { ...node, zIndex: operation.zIndex }
  return { ...node, ...operation.patch } as CanvasNode
}
