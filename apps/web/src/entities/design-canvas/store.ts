/**
 * [INPUT]: 依赖 Zustand、画布协议、设计服务与操作节点映射。
 * [OUTPUT]: 执行端的自定义片长副本按输入时的语言换算单位。按节点来源识别新建合成结果并在空选区中选中。创建节点时透传初始名称，展开 GIF 和追加图片时传递用户确认的界面语言。视频任务保存阶段、重试次数和原始原因，界面负责生成文案。提供 useDesignCanvas，按提交时的标题创建媒体处理副本，保存文档、选区、画布图片模型选择、撤销记录、媒体任务、原图恢复记录与制作问答状态。
 * 撤销与重做基于观察到的画布版本。分镜冲突保留历史条目并返回稳定原因码。
 * 制作确认返回稳定原因码。已失效的问题另带失效标记，保存结果须有已推进的制作版本。
 * [POS]: 画布实体的客户端状态；写入经设计服务，通知和重连读取按 revision 同步外部变更，编辑携带观察版本；原图后处理受阻时保留显式恢复入口，不自动重试。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
import { create } from 'zustand'
import { type CanvasProduction, productionQuestionMatches, DESIGN_MEDIA_STAGES, type CanvasApplyResponse, type CanvasChangedNotification, type CanvasActivityNotification, type CanvasDocument, type CanvasGenerationInput, type CanvasGenerationTask, type CanvasGetResponse, type CanvasJuryResult, type CanvasMediaImportSource, type CanvasExtractedMediaImport, type CanvasMediaProgressNotification, type CanvasMediaRequest, type CanvasMediaResponse, type CanvasNode, type CanvasOperation, type CanvasSelection, type ImageCanvasNode, type MediaProjectCanvasNode, type MediaProjectKind } from '@monkeyai/protocol'
import { designCall, DESIGN_MEDIA_TIMEOUT_MS } from '@/services/design'
import { errorMessage } from '@/shared/errors'
import { canvasOperationNodeIds } from './activity'
import { isCompositeImage } from './composite'
import { durationForProvider } from './duration-answer'
import i18next from 'i18next'

// 画布视图：文档、选区、撤销重做与媒体处理的进行状态。读写都经设计能力（services/design）；
// 别的窗口或 Agent 的改动经设计能力的通知进来（changed、juryChanged）；通知流断过时由 resync 补读。

interface HistoryEntry { undo: CanvasOperation; redo: CanvasOperation; storyboards?: Array<{ rootId: string; before: CanvasProduction; after: CanvasProduction }> }
type VideoProgress = 'queued' | 'backendRunning' | 'downloading' | 'checkOriginal'
  | { kind: 'waitOriginal'; seconds: number }
  | { kind: 'retryProgress'; current: number; total: number; reason: string }
  | { kind: 'raw'; message: string }

const VIDEO_STATUS_POLL_MS = 30_000

// 旧版执行设备通过进度消息传递重试次数。保留供应商原始原因，界面在显示时选择语言。
function videoProgress(message?: string): VideoProgress | undefined {
  if (message === 'pending') return 'queued'
  if (message === 'running') return 'backendRunning'
  if (message === 'succeeded') return 'downloading'
  if (!message?.startsWith('正在重试')) return
  const retry = /^正在重试\s+(\d+)\/(\d+)[：:]\s*([\s\S]*)$/.exec(message)
  return retry ? { kind: 'retryProgress', current: Number(retry[1]), total: Number(retry[2]), reason: retry[3]! } : { kind: 'raw', message }
}

interface VideoGenerationTask { request: Extract<CanvasGenerationInput, { kind: 'video' }>; status: 'running' | 'checking' | 'waiting' | 'unconfirmed' | 'failed'; error?: string; progress?: VideoProgress }
type ProcessingNodes = Record<string, true>
function videoFailureStatus(reason: string, accepted = false): 'unconfirmed' | 'failed' {
  if (/^media_video_generation_(?:timeout|unknown)(?::|$)/.test(reason)) return 'unconfirmed'
  return accepted && !/^media_video_generation_(?:failed|expired)(?::|$)|^canvas_generation_(?:target_changed|writeback_conflict)$/.test(reason) ? 'unconfirmed' : 'failed'
}
interface ImageTask { nodeId: string; action: 'extract_layers' | 'remove_background' | 'upscale' | 'repair' | 'erase'; status: 'running' | 'failed'; progress?: CanvasMediaProgressNotification; error?: string; prompt?: string }
const selectionSyncs = new Map<string, Promise<void>>()
interface PendingApply { id: number; operation: CanvasOperation; expectedRevision?: number }
// Keep pointer-release order over the async transport while replaying newer local previews over responses and notifications.
const pendingApplies = new Map<string, PendingApply[]>()
const applyQueues = new Map<string, Promise<void>>()
const nodeRevisions = new Map<string, Map<string, number>>()
const selectionRevisions = new Map<string, number>()
let nextApplyId = 0
let generationEpoch = 0
type ProductionQuestions = Array<{ header: string; question: string; multiSelect?: boolean; options: Array<{ label: string; description?: string }> }>
type ProductionAnswers = Array<{ header: string; question: string; selected: string[]; custom?: boolean }>
interface ProductionQuestionBinding { rootId: string; confirmationId: string }
interface PreparedProductionQuestion { questions: Array<ProductionQuestions[number] & { multiSelect: boolean }>; saveAnswer(answers: ProductionAnswers, inputLanguages?: readonly string[]): Promise<void> }
const changedProductionQuestion = (message = 'production_confirmation_changed') => Object.assign(new Error(message), { code: 'production_confirmation_changed' })
// 分镜问答只绑定完整原题，不恢复已退役的媒体生成确认。
const sameProductionQuestionIdentity = (expected: ProductionQuestions[number], actual: ProductionQuestions[number]) => expected.header === actual.header && expected.question === actual.question && Boolean(expected.multiSelect) === Boolean(actual.multiSelect) && expected.options.length === actual.options.length && expected.options.every(option => actual.options.filter(candidate => candidate.label === option.label).length === 1)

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
  generating: Record<string, ProcessingNodes | undefined>
  activity: Record<string, CanvasActivityNotification | undefined>
  agentProcessing: Record<string, ProcessingNodes | undefined>
  activityChanged(value: CanvasActivityNotification): void
  setAgentBusyNodes(sessionId: string, nodeIds: string[]): void
  isNodeBusy(sessionId: string, nodeId: string): boolean
  imageGenerationTasks: Record<string, CanvasGenerationTask[] | undefined>
  videoGenerationTasks: Record<string, Record<string, VideoGenerationTask | undefined> | undefined>
  retryVideoGeneration(sessionId: string, nodeId: string): Promise<void>
  splitting: Record<string, Record<string, ImageTask> | undefined>
  split(sessionId: string, nodeId: string, retry?: boolean, action?: 'extract_layers' | 'remove_background' | 'upscale' | 'repair', prompt?: string, titles?: Pick<CanvasMediaRequest, 'resultTitle' | 'bestEffortTitle'>): Promise<void>
  erase(sessionId: string, nodeId: string, strokes: Array<{ points: Array<{ x: number; y: number }>; radius: number }>, resultTitle?: string): Promise<void>
  errors: Record<string, string | undefined>
  selected: Record<string, CanvasSelection | undefined>
  imageGenerationModels: Record<string, string | undefined>
  selectImageGenerationModel(sessionId: string, modelId: string): void
  jury: Record<string, CanvasJuryResult | undefined>
  past: Record<string, HistoryEntry[] | undefined>
  future: Record<string, HistoryEntry[] | undefined>
  importImage(sessionId: string, input: { groupId?: string; name: string; dataUrl: string; x: number; y: number; width?: number; height?: number }): Promise<void>
  importVideo(sessionId: string, input: { groupId?: string; name: string; x: number; y: number; width: number; height: number; durationMs: number } & CanvasMediaImportSource, options?: { select?: boolean }): Promise<string | undefined>
  importAudio(sessionId: string, input: { groupId?: string; name: string; x: number; y: number; durationMs: number } & CanvasMediaImportSource, options?: { select?: boolean }): Promise<string | undefined>
  importExtractedMedia(sessionId: string, input: CanvasExtractedMediaImport): Promise<void>
  appendMediaProject(sessionId: string, input: { nodeId: string; kind: 'video' | 'audio'; name: string; durationMs: number } & CanvasMediaImportSource): Promise<void>
  appendVideoImage(sessionId: string, input: { nodeId: string; name: string; dataUrl: string; durationMs?: number }): Promise<void>
  appendVideoImages(sessionId: string, input: { nodeId: string; images: Array<{ imageNodeId?: string; name?: string; dataUrl?: string; expandGif?: boolean }>; durationMs?: number; language?: string }): Promise<void>
  expandGifTimeline(sessionId: string, input: { nodeId: string; startMs?: number; language?: string }): Promise<{ frameCount: number; originalFrameCount: number; durationMs: number; sampled: boolean }>
  createImage(sessionId: string, input: { groupId?: string; title?: string; x: number; y: number; width: number; height: number }): Promise<string | undefined>
  createVideo(sessionId: string, input: { groupId?: string; title?: string; x: number; y: number; width: number; height: number }): Promise<string | undefined>
  createMediaProject(sessionId: string, input: { groupId?: string; title?: string; initialTrackName?: string; projectKind: MediaProjectKind; x: number; y: number; width: number; height: number }): Promise<string | undefined>
  createText(sessionId: string, input: { groupId?: string; title?: string; x: number; y: number; width: number; height: number; fontSize?: number }): Promise<string | undefined>
  createHtml(sessionId: string, input: { groupId?: string; title?: string; language?: string; x: number; y: number; width: number; height: number }): Promise<string | undefined>
  production(sessionId: string, request: { root_id: string; action: 'create_storyboards' | 'prepare_video_plan' | 'create_project' | 'set_duration' | 'prepare_confirmation' | 'answer_confirmation'; group_id?: string; confirmation_kind?: 'duration' | 'script_review'; job_id?: string; confirmation_id?: string; answers?: ProductionAnswers; target_duration_ms?: number; operation_id?: string; project_id?: string; node_ids?: string[]; title?: string; expected_source_content?: string; expected_revision?: number }): Promise<CanvasDocument>
  prepareProductionQuestion(sessionId: string, questions: ProductionQuestions): Promise<PreparedProductionQuestion>
  answerProductionQuestion(sessionId: string, questions: ProductionQuestions, answers: ProductionAnswers, binding?: ProductionQuestionBinding, inputLanguages?: readonly string[]): Promise<void>
  load(sessionId: string): Promise<void>
  /**
   * 通知流断开又接上后补读：读过的画布换成设计能力手里的最新版（读的同时到了更新的就不动），
   * 再把界面的选区交回去（设计能力重启过就没有了）；上次没读成的重新读
   */
  resync(sessionId: string): Promise<void>
  apply(sessionId: string, operation: CanvasOperation): Promise<void>
  duplicate(sessionId: string, nodeIds: string[]): Promise<void>
  media(sessionId: string, request: Omit<CanvasMediaRequest, 'sessionId'>): Promise<void>
  generate(sessionId: string, request: CanvasGenerationInput, intent?: 'resume' | 'retry'): Promise<void>
  restoreGenerations(sessionId: string, tasks?: CanvasGenerationTask[]): void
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

function sameSelection(left: CanvasSelection | undefined, right: CanvasSelection | undefined): boolean {
  const leftIds = left?.nodeIds ?? [], rightIds = right?.nodeIds ?? []
  return left?.focusedNodeId === right?.focusedNodeId && leftIds.length === rightIds.length && leftIds.every((id, index) => id === rightIds[index])
}

function replaceSelection(selection: CanvasSelection | undefined, replacedNodeId: string, replacementNodeId?: string): CanvasSelection | undefined {
  if (!selection?.nodeIds.includes(replacedNodeId)) return selection
  const nodeIds = selection.nodeIds.flatMap(id => id === replacedNodeId ? replacementNodeId ? [replacementNodeId] : [] : [id])
  const focusedNodeId = selection.focusedNodeId === replacedNodeId ? replacementNodeId : selection.focusedNodeId
  return { nodeIds, ...(focusedNodeId && nodeIds.includes(focusedNodeId) ? { focusedNodeId } : {}) }
}

function affectedNodeIds(document: CanvasDocument | undefined, operation: CanvasOperation): string[] {
  if (operation.type === 'node.batch') return operation.operations.flatMap(item => affectedNodeIds(document, item))
  const ids = new Set(canvasOperationNodeIds(operation))
  if (operation.type === 'node.move' || operation.type === 'node.delete' || operation.type === 'node.update' && (operation.patch.x !== undefined || operation.patch.y !== undefined)) {
    for (const node of document?.nodes ?? []) if (node.groupId && ids.has(node.groupId)) ids.add(node.id)
  }
  return [...ids]
}

function recordNodeRevisions(sessionId: string, nodeIds: Iterable<string>, revision: number): void {
  let revisions = nodeRevisions.get(sessionId)
  if (!revisions) nodeRevisions.set(sessionId, revisions = new Map())
  for (const id of nodeIds) revisions.set(id, Math.max(revisions.get(id) ?? -1, revision))
}

function operationBlocked(state: CanvasViewState, sessionId: string, operation: CanvasOperation): boolean {
  if (operation.type === 'node.batch') return operation.operations.some(item => operationBlocked(state, sessionId, item))
  if (operation.type === 'node.create') return false
  const ids = new Set(canvasOperationNodeIds(operation))
  if (operation.type === 'node.update' && operation.patch.groupId !== undefined) {
    const node = state.documents[sessionId]?.nodes.find(node => node.id === operation.nodeId)
    // 只有归属真的变化才把两端分组纳入保护，生成写回保留 groupId 不受影响。
    if (node && (node.groupId ?? null) !== operation.patch.groupId) {
      if (node.groupId) ids.add(node.groupId)
      if (operation.patch.groupId) ids.add(operation.patch.groupId)
    }
  }
  if (operation.type === 'node.move' || operation.type === 'node.delete' || operation.type === 'node.update' && (operation.patch.x !== undefined || operation.patch.y !== undefined)) {
    for (const node of state.documents[sessionId]?.nodes ?? []) if (node.groupId && ids.has(node.groupId)) ids.add(node.id)
  }
  return [...ids].some(id => state.isNodeBusy(sessionId, id))
}

function mergeMediaDocument(sessionId: string, current: CanvasDocument | undefined, result: { document: CanvasDocument; nodeIds?: string[] }, replacedNodeId?: string): CanvasDocument {
  const { document } = result
  if (!current || current.id !== document.id) {
    nodeRevisions.delete(sessionId)
    recordNodeRevisions(sessionId, document.nodes.map(node => node.id), document.updatedAt)
    return document
  }
  if (current.revision !== undefined && document.revision !== undefined) return document.revision < current.revision ? current : document
  if (!result.nodeIds) {
    if (current.updatedAt > document.updatedAt) return current
    const previous = new Map(current.nodes.map(node => [node.id, node]))
    const incoming = new Map(document.nodes.map(node => [node.id, node]))
    const changed = [...new Set([...previous.keys(), ...incoming.keys()])].filter(id => JSON.stringify(previous.get(id)) !== JSON.stringify(incoming.get(id)))
    recordNodeRevisions(sessionId, changed, document.updatedAt)
    return document
  }
  const affected = new Set(result.nodeIds)
  if (replacedNodeId) affected.add(replacedNodeId)
  // 保留后续已确认的编辑及删除，但不能因无关节点更新就丢弃尚未收到的并发结果。
  for (const id of affected) if ((nodeRevisions.get(sessionId)?.get(id) ?? -1) > document.updatedAt) affected.delete(id)
  const createdIds = new Set(result.nodeIds)
  const created = document.nodes.filter(node => affected.has(node.id) && createdIds.has(node.id))
  recordNodeRevisions(sessionId, affected, document.updatedAt)
  return { ...current, nodes: [...current.nodes.filter(node => !affected.has(node.id)), ...created], updatedAt: Math.max(current.updatedAt, document.updatedAt) }
}

export const useDesignCanvas = create<CanvasViewState>((set, get) => ({
  documents: {}, loading: {}, processing: {}, generating: {}, activity: {}, agentProcessing: {}, videoGenerationTasks: {}, imageGenerationTasks: {}, splitting: {}, errors: {}, selected: {}, imageGenerationModels: {}, jury: {}, past: {}, future: {},
  selectImageGenerationModel: (sessionId, modelId) => set(state => ({ imageGenerationModels: { ...state.imageGenerationModels, [sessionId]: modelId } })),
  activityChanged: value => set(state => (state.activity[value.sessionId]?.revision ?? -1) > value.revision ? state : { activity: { ...state.activity, [value.sessionId]: value } }),
  setAgentBusyNodes: (sessionId, nodeIds) => set(state => ({ agentProcessing: { ...state.agentProcessing, [sessionId]: Object.fromEntries(nodeIds.map(id => [id, true as const])) } })),
  isNodeBusy: (sessionId, nodeId) => {
    const state = get()
    const nodes = state.documents[sessionId]?.nodes ?? []
    const node = nodes.find(item => item.id === nodeId)
    const family = node?.type === 'group' ? nodes.filter(item => item.id === nodeId || item.groupId === nodeId) : nodes.filter(item => item.id === nodeId || node?.groupId && item.id === node.groupId)
    return family.some(item => Boolean(item.locked || item.type === 'html' && item.draft || state.processing[sessionId]?.[item.id] || state.generating[sessionId]?.[item.id] || state.agentProcessing[sessionId]?.[item.id] || state.activity[sessionId]?.tasks.some(task => task.nodeId === item.id)))
  },
  prepareProductionQuestion: async (sessionId, questions) => {
    const epoch = generationEpoch
    const captured = structuredClone(questions)
    const bind = (document?: CanvasDocument) => {
      const roots = document?.nodes.filter(node => node.type === 'text' && node.production?.kind === 'storyboard' && ['duration', 'script_review'].includes(node.production.confirmation?.kind ?? '') && node.production.confirmation?.questions.length === captured.length && node.production.confirmation.questions.every(expected => captured.some(actual => sameProductionQuestionIdentity(expected, actual)))) ?? []
      if (roots.length > 1) return 'ambiguous' as const
      const root = roots[0]
      return root?.type === 'text' ? { rootId: root.id, confirmationId: root.production!.confirmation!.id, questions: captured.map(actual => structuredClone(root.production!.confirmation!.questions.find(expected => sameProductionQuestionIdentity(expected, actual))!)) } : undefined
    }
    const cached = bind(get().documents[sessionId])
    const displayed = cached === 'ambiguous' ? undefined : cached
    const { document } = await designCall<CanvasGetResponse>('canvas_get', { sessionId })
    if (epoch !== generationEpoch) throw new Error('production_session_expired')
    const latest = bind(document)
    if (latest === 'ambiguous') throw new Error('production_confirmation_ambiguous')
    if (displayed && (!latest || latest.rootId !== displayed.rootId || latest.confirmationId !== displayed.confirmationId) || !latest && document.nodes.some(node => node.type === 'text' && node.production?.confirmation?.questions.some(expected => captured.some(actual => expected.header === actual.header)))) throw changedProductionQuestion()
    const current = get().documents[sessionId]
    const newer = current && ((current.revision !== undefined && document.revision !== undefined ? current.revision > document.revision : current.updatedAt > document.updatedAt) || current.nodes.some(node => node.type === 'text' && node.production && document.nodes.some(incoming => incoming.id === node.id && incoming.type === 'text' && (incoming.production?.revision ?? -1) < node.production!.revision)))
    if (newer && latest) throw changedProductionQuestion()
    if (!newer) set(state => ({ documents: { ...state.documents, [sessionId]: applyPending(sessionId, mergeMediaDocument(sessionId, state.documents[sessionId], { document })) } }))
    const canonical = (latest?.questions ?? captured).map(question => ({ ...question, multiSelect: Boolean(question.multiSelect) }))
    return {
      questions: canonical,
      saveAnswer: async (answers, inputLanguages) => {
        if (epoch !== generationEpoch) throw new Error('production_session_expired')
        await get().answerProductionQuestion(sessionId, canonical, answers, latest, inputLanguages)
      },
    }
  },
  answerProductionQuestion: async (sessionId, questions, answers, binding, inputLanguages) => {
    const language = i18next.language
    const epoch = generationEpoch
    const { document } = await designCall<CanvasGetResponse>('canvas_get', { sessionId })
    if (epoch !== generationEpoch) throw new Error('production_session_expired')
    const matches = document.nodes.filter(node => node.type === 'text' && node.production?.confirmation?.questions.every(expected => questions.some(actual => productionQuestionMatches(expected, actual))))
    if (!matches.length) {
      if (binding || document.nodes.some(node => node.type === 'text' && node.production?.confirmation?.questions.some(expected => questions.some(actual => expected.header === actual.header)))) throw changedProductionQuestion()
      return
    }
    if (matches.length !== 1) throw new Error('production_confirmation_ambiguous')
    const root = matches[0]!
    if (root.type !== 'text') return
    const confirmation = root.production!.confirmation!
    if (binding && (root.id !== binding.rootId || confirmation.id !== binding.confirmationId)) throw changedProductionQuestion()
    if (root.production!.kind !== 'storyboard' || !['duration', 'script_review'].includes(confirmation.kind)) throw changedProductionQuestion('production_confirmation_retired')
    const providerAnswers = confirmation.kind === 'duration' ? answers.map((answer, index) =>
      answer.custom && answer.selected.length === 1
        ? { ...answer, selected: [durationForProvider(answer.selected[0]!, inputLanguages?.[index] ?? language)] }
        : answer,
    ) : answers
    let saved: CanvasDocument
    try {
      saved = await get().production(sessionId, { root_id: root.id, action: 'answer_confirmation', confirmation_id: confirmation.id, expected_revision: confirmation.revision, answers: providerAnswers })
    } catch (error) {
      const reason = errorMessage(error)
      if (reason.includes('production_revision_conflict') || reason.includes('production_confirmation_changed')) throw changedProductionQuestion()
      if (reason === 'production_session_expired' || reason === 'invalid_production_answer') throw error
      throw new Error('production_answer_save_failed', { cause: error })
    }
    const savedRoot = saved.nodes.find(node => node.id === root.id)
    if (savedRoot?.type !== 'text' || !savedRoot.production || savedRoot.production.revision <= confirmation.revision || savedRoot.production.confirmation?.id === confirmation.id) throw new Error('production_answer_unverified')
  },
  production: async (sessionId, request) => {
    const epoch = generationEpoch
    const result = await designCall<CanvasApplyResponse>('canvas_production', { sessionId, ...request })
    if (epoch !== generationEpoch) throw new Error('production_session_expired')
    set(state => {
      const current = state.documents[sessionId]
      const oldRoot = current?.nodes.find(node => node.id === request.root_id)
      const incomingRoot = result.document.nodes.find(node => node.id === request.root_id)
      if (oldRoot?.type === 'text' && incomingRoot?.type === 'text' && (oldRoot.production?.revision ?? -1) > (incomingRoot.production?.revision ?? -1)) return state
      return { documents: { ...state.documents, [sessionId]: applyPending(sessionId, mergeMediaDocument(sessionId, current, result)) } }
    })
    return get().documents[sessionId]!
  },
  load: async (sessionId) => {
    const epoch = generationEpoch
    set(state => ({ loading: { ...state.loading, [sessionId]: true }, errors: { ...state.errors, [sessionId]: undefined } }))
    try {
      const result = await designCall<CanvasGetResponse>('canvas_get', { sessionId })
      if (epoch !== generationEpoch) return
      set(state => ({ documents: { ...state.documents, [sessionId]: applyPending(sessionId, mergeMediaDocument(sessionId, state.documents[sessionId], result)) }, loading: { ...state.loading, [sessionId]: false } }))
      if (result.activity) get().activityChanged(result.activity)
      get().restoreGenerations(sessionId, result.generationTasks)
    } catch (error) {
      if (epoch !== generationEpoch) return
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
    const epoch = generationEpoch
    const result = await designCall<CanvasGetResponse>('canvas_get', { sessionId })
    if (epoch !== generationEpoch) return
    set(current => {
      const known = current.documents[sessionId]
      // 读的这段时间账号换过（store 清空）就不写；本地改动或推来的通知已经带回同一份或更新的画布，也不拿它盖掉
      if (!known) return current
      if (known.id === result.document.id && (result.document.revision !== undefined && known.revision !== undefined ? result.document.revision <= known.revision : result.document.updatedAt <= known.updatedAt)) return current
      return { documents: { ...current.documents, [sessionId]: applyPending(sessionId, mergeMediaDocument(sessionId, current.documents[sessionId], result)) }, errors: { ...current.errors, [sessionId]: undefined } }
    })
    if (result.activity) get().activityChanged(result.activity)
    get().restoreGenerations(sessionId, result.generationTasks)
    await get().syncSelection(sessionId)
  },
  restoreGenerations: (sessionId, tasks) => {
    set(state => ({ imageGenerationTasks: { ...state.imageGenerationTasks, [sessionId]: tasks?.filter(task => task.request.kind === 'image' && task.blocked && task.sourcePath) ?? [] } }))
    for (const task of tasks ?? []) {
      const { nodeId } = task.request
      const document = get().documents[sessionId]
      const node = document?.nodes.find(item => item.id === nodeId)
      if (!node || node.locked || node.type !== task.request.kind || get().processing[sessionId]?.[nodeId]) continue
      // 制作视频的恢复和付费重试仍由制作记录驱动，不转成自由生成任务。
      if (document?.nodes.some(root => root.type === 'text' && (task.request.kind === 'video' && root.production?.jobs.some(job => job.kind === 'video' && job.nodeId === nodeId) || root.production?.revisions?.some(revision => revision.baseJobs.some(job => job.nodeId === nodeId && job.submitted))))) continue
      if (task.resumable && !task.blocked && !/^media_(?:video_)?generation_unknown(?::|$)/.test(task.error ?? '')) {
        void get().generate(sessionId, task.request, 'resume').catch(() => {})
      } else if (task.status === 'failed') {
        set(state => ({
          errors: { ...state.errors, [sessionId]: task.error },
          ...(task.request.kind === 'video' ? { videoGenerationTasks: { ...state.videoGenerationTasks, [sessionId]: { ...state.videoGenerationTasks[sessionId], [nodeId]: { request: task.request, status: videoFailureStatus(task.error ?? ''), error: task.error } } } } : {}),
        }))
      }
    }
  },
  apply: async (sessionId, operation) => {
    if (operationBlocked(get(), sessionId, operation)) throw new Error('canvas_node_busy')
    const before = get().documents[sessionId]
    const undo = before ? inverse(before, operation) : undefined
    const pending: PendingApply = { id: ++nextApplyId, operation, expectedRevision: before?.revision }
    pendingApplies.set(sessionId, [...(pendingApplies.get(sessionId) ?? []), pending])
    if (before) set(state => ({ documents: { ...state.documents, [sessionId]: applyLocally(before, operation) } }))

    const previous = applyQueues.get(sessionId) ?? Promise.resolve()
    const task = previous.catch(() => {}).then(async () => {
      try {
        if (operationBlocked(get(), sessionId, operation)) throw new Error('canvas_node_busy')
        const result = await designCall<{ document: CanvasDocument; commandRevision?: number }>('canvas_apply', { sessionId, operation, ...(pending.expectedRevision === undefined ? {} : { expectedRevision: pending.expectedRevision }) })
        // 仅推进本窗口已确认的提交；补读包含的他端修改不作为排队草稿的新基线。
        const committed = result.commandRevision ?? result.document.revision
        if (pending.expectedRevision !== undefined && committed !== undefined) {
          for (const next of pendingApplies.get(sessionId) ?? []) {
            if (next.id !== pending.id && next.expectedRevision === pending.expectedRevision) next.expectedRevision = committed
          }
        }
        removePendingApply(sessionId, pending.id)
        recordNodeRevisions(sessionId, affectedNodeIds(before, operation), result.document.updatedAt)
        set(state => ({
          documents: { ...state.documents, [sessionId]: applyPending(sessionId, mergeMediaDocument(sessionId, state.documents[sessionId], result)) }, errors: { ...state.errors, [sessionId]: undefined },
          ...(undo ? { past: { ...state.past, [sessionId]: cap([...(state.past[sessionId] ?? []), { undo, redo: replayOperation(operation), storyboards: storyboardHistory(before, result.document) }]) }, future: { ...state.future, [sessionId]: [] } } : {}),
        }))
      } catch (error) {
        removePendingApply(sessionId, pending.id)
        try {
          const result = await designCall<{ document: CanvasDocument }>('canvas_get', { sessionId })
          set(state => ({ documents: { ...state.documents, [sessionId]: applyPending(sessionId, mergeMediaDocument(sessionId, state.documents[sessionId], result)) } }))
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
    const nodes = result.document.nodes.filter(node => result.nodeIds.includes(node.id)).sort((a, b) => Number(b.type === 'group') - Number(a.type === 'group'))
    const entry: HistoryEntry = {
      undo: { type: 'node.batch', operations: [...nodes].reverse().map(node => ({ type: 'node.delete', nodeId: node.id })) },
      redo: { type: 'node.batch', operations: nodes.map(node => ({ type: 'node.create', node })) },
    }
    set(state => ({ documents: { ...state.documents, [sessionId]: applyPending(sessionId, mergeMediaDocument(sessionId, state.documents[sessionId], result)) }, past: { ...state.past, [sessionId]: cap([...(state.past[sessionId] ?? []), entry]) }, future: { ...state.future, [sessionId]: [] } }))
    const copiedGroups = new Set(nodes.filter(node => node.type === 'group').map(node => node.id))
    const selectedIds = nodes.filter(node => !node.groupId || !copiedGroups.has(node.groupId)).map(node => node.id)
    get().select(sessionId, selectedIds, selectedIds.at(-1))
  },
  importImage: async (sessionId, input) => {
    const result = await designCall<CanvasMediaResponse>('canvas_import_image', { sessionId, ...input })
    const nodes = result.document.nodes.filter(node => result.nodeIds.includes(node.id))
    const entry: HistoryEntry = {
      undo: { type: 'node.batch', operations: nodes.map(node => ({ type: 'node.delete', nodeId: node.id })) },
      redo: { type: 'node.batch', operations: nodes.map(node => ({ type: 'node.create', node })) },
    }
    set(state => ({ documents: { ...state.documents, [sessionId]: applyPending(sessionId, mergeMediaDocument(sessionId, state.documents[sessionId], result)) }, past: { ...state.past, [sessionId]: cap([...(state.past[sessionId] ?? []), entry]) }, future: { ...state.future, [sessionId]: [] } }))
    const focused = result.nodeIds.at(-1)
    get().select(sessionId, focused ? [focused] : [], focused)
  },
  importVideo: async (sessionId, input, options) => {
    const result = await designCall<CanvasMediaResponse>('canvas_import_video', { sessionId, ...input })
    const nodes = result.document.nodes.filter(node => result.nodeIds.includes(node.id))
    const entry: HistoryEntry = {
      undo: { type: 'node.batch', operations: nodes.map(node => ({ type: 'node.delete', nodeId: node.id })) },
      redo: { type: 'node.batch', operations: nodes.map(node => ({ type: 'node.create', node })) },
    }
    set(state => ({ documents: { ...state.documents, [sessionId]: applyPending(sessionId, mergeMediaDocument(sessionId, state.documents[sessionId], result)) }, past: { ...state.past, [sessionId]: cap([...(state.past[sessionId] ?? []), entry]) }, future: { ...state.future, [sessionId]: [] } }))
    const focused = result.nodeIds.at(-1)
    if (options?.select !== false) get().select(sessionId, focused ? [focused] : [], focused)
    return focused
  },
  importAudio: async (sessionId, input, options) => {
    const result = await designCall<CanvasMediaResponse>('canvas_import_audio', { sessionId, ...input })
    const nodes = result.document.nodes.filter(node => result.nodeIds.includes(node.id))
    const entry: HistoryEntry = {
      undo: { type: 'node.batch', operations: nodes.map(node => ({ type: 'node.delete', nodeId: node.id })) },
      redo: { type: 'node.batch', operations: nodes.map(node => ({ type: 'node.create', node })) },
    }
    set(state => ({ documents: { ...state.documents, [sessionId]: applyPending(sessionId, mergeMediaDocument(sessionId, state.documents[sessionId], result)) }, past: { ...state.past, [sessionId]: cap([...(state.past[sessionId] ?? []), entry]) }, future: { ...state.future, [sessionId]: [] } }))
    const focused = result.nodeIds.at(-1)
    if (options?.select !== false) get().select(sessionId, focused ? [focused] : [], focused)
    return focused
  },
  importExtractedMedia: async (sessionId, input) => {
    const result = await designCall<CanvasMediaResponse>('canvas_import_extracted_media', { sessionId, ...input })
    const nodes = result.document.nodes.filter(node => result.nodeIds.includes(node.id))
    const entry: HistoryEntry = {
      undo: { type: 'node.batch', operations: nodes.map(node => ({ type: 'node.delete', nodeId: node.id })) },
      redo: { type: 'node.batch', operations: nodes.map(node => ({ type: 'node.create', node })) },
    }
    set(state => ({ documents: { ...state.documents, [sessionId]: applyPending(sessionId, mergeMediaDocument(sessionId, state.documents[sessionId], result)) }, past: { ...state.past, [sessionId]: cap([...(state.past[sessionId] ?? []), entry]) }, future: { ...state.future, [sessionId]: [] } }))
    get().select(sessionId, result.nodeIds, result.nodeIds.at(-1))
  },
  appendMediaProject: async (sessionId, input) => {
    const before = get().documents[sessionId]?.nodes.find((node): node is MediaProjectCanvasNode => node.id === input.nodeId && node.type === 'media-project')
    const result = await designCall<CanvasMediaResponse>('canvas_append_media_project', { sessionId, ...input })
    const after = result.document.nodes.find((node): node is MediaProjectCanvasNode => node.id === input.nodeId && node.type === 'media-project')
    const entry: HistoryEntry | undefined = before && after ? {
      undo: { type: 'node.update', nodeId: input.nodeId, patch: { type: 'media-project', tracks: before.tracks, durationMs: before.durationMs } },
      redo: { type: 'node.update', nodeId: input.nodeId, patch: { type: 'media-project', tracks: after.tracks, durationMs: after.durationMs } },
    } : undefined
    set(state => ({ documents: { ...state.documents, [sessionId]: applyPending(sessionId, mergeMediaDocument(sessionId, state.documents[sessionId], result)) }, ...(entry ? { past: { ...state.past, [sessionId]: cap([...(state.past[sessionId] ?? []), entry]) } } : {}), future: { ...state.future, [sessionId]: [] } }))
    get().select(sessionId, [input.nodeId], input.nodeId)
  },
  appendVideoImage: async (sessionId, input) => {
    await get().appendVideoImages(sessionId, { nodeId: input.nodeId, images: [{ name: input.name, dataUrl: input.dataUrl }], durationMs: input.durationMs })
  },
  appendVideoImages: async (sessionId, input) => {
    if (get().isNodeBusy(sessionId, input.nodeId)) throw new Error('canvas_node_busy')
    const before = get().documents[sessionId]?.nodes.find(node => node.id === input.nodeId)
    if (!before || before.type !== 'video' || before.source) throw new Error('invalid_canvas_video_target')
    set(state => ({ processing: { ...state.processing, [sessionId]: processingNodes(state.processing[sessionId], [input.nodeId], true) } }))
    try {
      const result = await designCall<CanvasMediaResponse>('canvas_append_video_images', { sessionId, ...input })
      const after = result.document.nodes.find(node => node.id === input.nodeId)
      if (!after || after.type !== 'video') throw new Error('invalid_canvas_video_target')
      const entry: HistoryEntry = {
        undo: { type: 'node.update', nodeId: input.nodeId, patch: { type: 'video', clips: before.clips ?? [], durationMs: before.durationMs ?? null, empty: before.empty ?? null, loopCount: before.loopCount ?? null } },
        redo: { type: 'node.update', nodeId: input.nodeId, patch: { type: 'video', clips: after.clips ?? [], durationMs: after.durationMs ?? null, empty: after.empty ?? null, loopCount: after.loopCount ?? null } },
      }
      set(state => ({ documents: { ...state.documents, [sessionId]: applyPending(sessionId, mergeMediaDocument(sessionId, state.documents[sessionId], result)) }, past: { ...state.past, [sessionId]: cap([...(state.past[sessionId] ?? []), entry]) }, future: { ...state.future, [sessionId]: [] } }))
      get().select(sessionId, [input.nodeId], input.nodeId)
    } finally {
      set(state => ({ processing: { ...state.processing, [sessionId]: processingNodes(state.processing[sessionId], [input.nodeId], false) } }))
    }
  },
  expandGifTimeline: async (sessionId, input) => {
    const result = await designCall<CanvasMediaResponse & { frameCount: number; originalFrameCount: number; durationMs: number; sampled: boolean }>('canvas_expand_gif_timeline', { sessionId, ...input })
    const nodes = result.document.nodes.filter(node => result.nodeIds.includes(node.id))
    const entry: HistoryEntry = {
      undo: { type: 'node.batch', operations: nodes.map(node => ({ type: 'node.delete', nodeId: node.id })) },
      redo: { type: 'node.batch', operations: nodes.map(node => ({ type: 'node.create', node })) },
    }
    set(state => ({ documents: { ...state.documents, [sessionId]: applyPending(sessionId, mergeMediaDocument(sessionId, state.documents[sessionId], result)) }, past: { ...state.past, [sessionId]: cap([...(state.past[sessionId] ?? []), entry]) }, future: { ...state.future, [sessionId]: [] } }))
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
    set(state => ({ documents: { ...state.documents, [sessionId]: applyPending(sessionId, mergeMediaDocument(sessionId, state.documents[sessionId], result)) }, past: { ...state.past, [sessionId]: cap([...(state.past[sessionId] ?? []), entry]) }, future: { ...state.future, [sessionId]: [] } }))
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
    set(state => ({ documents: { ...state.documents, [sessionId]: applyPending(sessionId, mergeMediaDocument(sessionId, state.documents[sessionId], result)) }, past: { ...state.past, [sessionId]: cap([...(state.past[sessionId] ?? []), entry]) }, future: { ...state.future, [sessionId]: [] } }))
    const focused = result.nodeIds.at(-1)
    get().select(sessionId, focused ? [focused] : [], focused)
    return focused
  },
  createMediaProject: async (sessionId, input) => {
    const result = await designCall<CanvasMediaResponse>('canvas_create_media_project', { sessionId, ...input })
    const nodes = result.document.nodes.filter(node => result.nodeIds.includes(node.id))
    const entry: HistoryEntry = { undo: { type: 'node.batch', operations: nodes.map(node => ({ type: 'node.delete', nodeId: node.id })) }, redo: { type: 'node.batch', operations: nodes.map(node => ({ type: 'node.create', node })) } }
    set(state => ({ documents: { ...state.documents, [sessionId]: applyPending(sessionId, mergeMediaDocument(sessionId, state.documents[sessionId], result)) }, past: { ...state.past, [sessionId]: cap([...(state.past[sessionId] ?? []), entry]) }, future: { ...state.future, [sessionId]: [] } }))
    const focused = result.nodeIds.at(-1)
    get().select(sessionId, focused ? [focused] : [], focused)
    return focused
  },
  createText: async (sessionId, input) => {
    const result = await designCall<CanvasMediaResponse>('canvas_create_text', { sessionId, ...input })
    const nodes = result.document.nodes.filter(node => result.nodeIds.includes(node.id))
    const entry: HistoryEntry = { undo: { type: 'node.batch', operations: nodes.map(node => ({ type: 'node.delete', nodeId: node.id })) }, redo: { type: 'node.batch', operations: nodes.map(node => ({ type: 'node.create', node })) } }
    set(state => ({ documents: { ...state.documents, [sessionId]: applyPending(sessionId, mergeMediaDocument(sessionId, state.documents[sessionId], result)) }, past: { ...state.past, [sessionId]: cap([...(state.past[sessionId] ?? []), entry]) }, future: { ...state.future, [sessionId]: [] } }))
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
    set(state => ({ documents: { ...state.documents, [sessionId]: applyPending(sessionId, mergeMediaDocument(sessionId, state.documents[sessionId], result)) }, past: { ...state.past, [sessionId]: cap([...(state.past[sessionId] ?? []), entry]) }, future: { ...state.future, [sessionId]: [] } }))
    const focused = result.nodeIds.at(-1)
    get().select(sessionId, focused ? [focused] : [], focused)
    return focused
  },
  split: async (sessionId, nodeId, retry = false, action = 'extract_layers', prompt, titles) => {
    if (get().isNodeBusy(sessionId, nodeId)) return
    const document = get().documents[sessionId]
    const source = document?.nodes.find(node => node.id === nodeId)
    const legacyPoster = source?.type === 'html' && action === 'extract_layers' && Boolean(source.preview)
    if (!source || source.locked || (source.type !== 'image' && !legacyPoster)) return
    const subject = prompt?.trim().slice(0, 2_000)
    const actionTitle = action === 'remove_background' ? '消除背景' : action === 'upscale' ? '高清' : action === 'repair' ? '修复' : '分层'
    const copy: ImageCanvasNode = retry && source.type === 'image' ? source : source.type === 'image'
      ? { ...source, layerGroupId: undefined, layerKind: undefined, id: crypto.randomUUID(), title: titles?.resultTitle ?? `${source.title ?? '图片'} · ${actionTitle}副本`, x: source.x + source.width + 40, zIndex: Math.max(0, ...document!.nodes.map(node => node.zIndex)) + 1 }
      : { id: crypto.randomUUID(), type: 'image', source: source.preview!, title: titles?.resultTitle ?? `${source.title ?? '海报'} · 分层副本`, x: source.x + source.width + 40, y: source.y, width: source.width, height: source.height, zIndex: Math.max(0, ...document!.nodes.map(node => node.zIndex)) + 1 }
    const task: ImageTask = { nodeId: copy.id, action, status: 'running', ...(subject ? { prompt: subject } : {}), ...(action === 'extract_layers' ? { progress: { sessionId, nodeId: copy.id, stage: 'identifying' as const } } : {}) }
    set(state => ({
      processing: { ...state.processing, [sessionId]: processingNodes(state.processing[sessionId], [copy.id], true) },
      splitting: { ...state.splitting, [sessionId]: imageTasks(state.splitting[sessionId], copy.id, task) },
    }))
    try {
      if (!retry) await get().apply(sessionId, { type: 'node.create', node: copy })
      get().select(sessionId, [copy.id], copy.id)
      await get().media(sessionId, { nodeId: copy.id, action, replaceNodeId: copy.id, ...titles, ...(subject ? { prompt: subject } : {}) })
      set(state => ({
        processing: { ...state.processing, [sessionId]: processingNodes(state.processing[sessionId], [copy.id], false) },
        splitting: { ...state.splitting, [sessionId]: imageTasks(state.splitting[sessionId], copy.id) },
      }))
    } catch (error) {
      set(state => ({
        processing: { ...state.processing, [sessionId]: processingNodes(state.processing[sessionId], [copy.id], false) },
        errors: { ...state.errors, [sessionId]: errorMessage(error) },
        splitting: { ...state.splitting, [sessionId]: imageTasks(state.splitting[sessionId], copy.id, { nodeId: copy.id, action, status: 'failed', error: errorMessage(error), ...(subject ? { prompt: subject } : {}) }) },
      }))
      throw error
    }
  },
  erase: async (sessionId, nodeId, strokes, resultTitle) => {
    if (get().isNodeBusy(sessionId, nodeId)) return
    const document = get().documents[sessionId]
    const source = document?.nodes.find(node => node.id === nodeId)
    if (!source || source.type !== 'image' || source.locked) return
    const copy = { ...source, layerGroupId: undefined, layerKind: undefined, id: crypto.randomUUID(), title: resultTitle ?? `${source.title ?? '图片'} · 消除副本`, x: source.x + source.width + 40, zIndex: Math.max(0, ...document!.nodes.map(node => node.zIndex)) + 1 }
    set(state => ({
      processing: { ...state.processing, [sessionId]: processingNodes(state.processing[sessionId], [copy.id], true) },
      splitting: { ...state.splitting, [sessionId]: imageTasks(state.splitting[sessionId], copy.id, { nodeId: copy.id, action: 'erase', status: 'running' }) },
    }))
    try {
      await get().apply(sessionId, { type: 'node.create', node: copy })
      get().select(sessionId, [copy.id], copy.id)
      await get().media(sessionId, { nodeId: copy.id, action: 'erase', strokes, replaceNodeId: copy.id, ...(resultTitle && { resultTitle }) })
      set(state => ({
        processing: { ...state.processing, [sessionId]: processingNodes(state.processing[sessionId], [copy.id], false) },
        splitting: { ...state.splitting, [sessionId]: imageTasks(state.splitting[sessionId], copy.id) },
      }))
    } catch (error) {
      set(state => ({
        processing: { ...state.processing, [sessionId]: processingNodes(state.processing[sessionId], [copy.id], false) },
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
        documents: { ...state.documents, [sessionId]: applyPending(sessionId, mergeMediaDocument(sessionId, state.documents[sessionId], result, request.replaceNodeId)) },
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
  retryVideoGeneration: async (sessionId, nodeId) => {
    const task = get().videoGenerationTasks[sessionId]?.[nodeId]
    const node = get().documents[sessionId]?.nodes.find(node => node.id === nodeId)
    if (!task || !['failed', 'unconfirmed'].includes(task.status) || node?.type !== 'video' || node.locked) return
    await get().generate(sessionId, task.request, task.status === 'unconfirmed' ? 'resume' : 'retry')
  },
  generate: async (sessionId, request, intent) => {
    const epoch = generationEpoch
    const nodeId = request.nodeId
    const selectionBefore = get().selected[sessionId]
    const selectionRevisionBefore = selectionRevisions.get(sessionId)
    if (get().processing[sessionId]?.[nodeId]) throw new Error('canvas_generation_in_progress')
    if (intent !== 'resume' && get().isNodeBusy(sessionId, nodeId)) throw new Error('canvas_node_busy')
    const original = get().documents[sessionId]?.nodes.find(node => node.id === nodeId)
    let accepted = intent === 'resume'
    set(state => ({
      processing: { ...state.processing, [sessionId]: processingNodes(state.processing[sessionId], [nodeId], true) },
      generating: { ...state.generating, [sessionId]: processingNodes(state.generating[sessionId], [nodeId], true) },
      ...(request.kind === 'video' ? { videoGenerationTasks: { ...state.videoGenerationTasks, [sessionId]: { ...state.videoGenerationTasks[sessionId], [nodeId]: { request: structuredClone(request), status: intent === 'resume' ? 'checking' as const : 'running' as const } } } } : {}),
      errors: { ...state.errors, [sessionId]: undefined },
    }))
    try {
      let resume = intent === 'resume'
      let result: CanvasMediaResponse
      for (;;) {
        if (epoch !== generationEpoch) return
        try {
          result = await designCall<CanvasMediaResponse>(resume ? 'canvas_resume_media' : 'canvas_generate_media', resume ? { sessionId, nodeId } : { sessionId, ...request, ...(intent === 'retry' ? { retry: true } : {}) }, {
            timeout: request.kind === 'video' ? 21 * 60_000 : DESIGN_MEDIA_TIMEOUT_MS,
            ...(request.kind === 'video' ? { onprogress: (progress: { message?: string }) => {
              if (epoch !== generationEpoch) return
              const task = get().videoGenerationTasks[sessionId]?.[nodeId]
              if (!task || task.status === 'failed' || task.status === 'waiting') return
              const stage = videoProgress(progress.message)
              if (typeof stage === 'string') accepted = true
              set(state => ({ videoGenerationTasks: { ...state.videoGenerationTasks, [sessionId]: { ...state.videoGenerationTasks[sessionId], [nodeId]: { ...task, progress: stage } } } }))
            } } : {}),
          })
          break
        } catch (error) {
          if (epoch !== generationEpoch) throw error
          const timedOut = errorMessage(error) === 'media_video_generation_timeout' || (error as { code?: number })?.code === -32001
          if (request.kind !== 'video' || !timedOut) throw error
          // 查询超时不等于生成失败；只恢复已持久化的任务，绝不在此重新提交。
          const snapshot = await designCall<CanvasGetResponse>('canvas_get', { sessionId })
          if (epoch !== generationEpoch) return
          const persisted = snapshot.generationTasks?.find(task => task.request.nodeId === nodeId)
          if (!persisted?.resumable) throw persisted?.error ? new Error(persisted.error) : error
          accepted = true
          const task = get().videoGenerationTasks[sessionId]?.[nodeId]
          if (!task) return
          set(state => ({ videoGenerationTasks: { ...state.videoGenerationTasks, [sessionId]: { ...state.videoGenerationTasks[sessionId], [nodeId]: { ...task, status: 'waiting', progress: { kind: 'waitOriginal' as const, seconds: VIDEO_STATUS_POLL_MS / 1000 } } } } }))
          await new Promise(resolve => setTimeout(resolve, VIDEO_STATUS_POLL_MS))
          if (epoch !== generationEpoch) return
          const node = get().documents[sessionId]?.nodes.find(node => node.id === nodeId)
          if (!node || node.type !== 'video' || node.source !== (original && 'source' in original ? original.source : undefined)) throw new Error('canvas_generation_target_changed')
          if (node.locked) throw new Error('canvas_generation_target_locked')
          resume = true
          set(state => ({ videoGenerationTasks: { ...state.videoGenerationTasks, [sessionId]: { ...state.videoGenerationTasks[sessionId], [nodeId]: { ...task, status: 'checking', progress: 'checkOriginal' as const } } } }))
        }
      }
      if (epoch !== generationEpoch) return
      set(state => ({ imageGenerationTasks: { ...state.imageGenerationTasks, [sessionId]: state.imageGenerationTasks[sessionId]?.filter(task => task.request.nodeId !== nodeId) } }))
      // 图片编辑保留原图并旁置；视频替换或空容器填充沿用原节点 ID。
      const replaced = result.nodeIds.includes(nodeId) ? original : undefined
      const created = result.document.nodes.filter(node => result.nodeIds.includes(node.id))
      const undo: CanvasOperation = { type: 'node.batch', operations: [...created.map(node => ({ type: 'node.delete' as const, nodeId: node.id })), ...(replaced ? [{ type: 'node.create' as const, node: replaced }] : [])] }
      const redo: CanvasOperation = { type: 'node.batch', operations: [...(replaced ? [{ type: 'node.delete' as const, nodeId: replaced.id }] : []), ...created.map(node => ({ type: 'node.create' as const, node }))] }
      set(state => ({
        documents: { ...state.documents, [sessionId]: applyPending(sessionId, mergeMediaDocument(sessionId, state.documents[sessionId], result, replaced?.id)) },
        ...(request.kind === 'video' ? { videoGenerationTasks: { ...state.videoGenerationTasks, [sessionId]: { ...state.videoGenerationTasks[sessionId], [nodeId]: undefined } } } : {}),
        processing: { ...state.processing, [sessionId]: processingNodes(state.processing[sessionId], [nodeId], false) },
        generating: { ...state.generating, [sessionId]: processingNodes(state.generating[sessionId], [nodeId], false) },
        past: { ...state.past, [sessionId]: cap([...(state.past[sessionId] ?? []), { undo, redo }]) }, future: { ...state.future, [sessionId]: [] },
      }))
      if (selectionRevisions.get(sessionId) === selectionRevisionBefore && sameSelection(get().selected[sessionId], selectionBefore)) get().select(sessionId, result.nodeIds, result.nodeIds.at(-1))
    } catch (error) {
      const reason = errorMessage(error)
      const status = videoFailureStatus(reason, accepted || (error as { code?: number })?.code === -32001)
      if (epoch === generationEpoch) set(state => ({
        processing: { ...state.processing, [sessionId]: processingNodes(state.processing[sessionId], [nodeId], false) },
        generating: { ...state.generating, [sessionId]: processingNodes(state.generating[sessionId], [nodeId], false) },
        ...(request.kind === 'video' ? { videoGenerationTasks: { ...state.videoGenerationTasks, [sessionId]: { ...state.videoGenerationTasks[sessionId], [nodeId]: { request: structuredClone(request), status, error: reason } } } } : {}),
        errors: { ...state.errors, [sessionId]: errorMessage(error) },
      }))
      if (request.kind === 'image' && epoch === generationEpoch) {
        // 只读取恢复记录；阻塞产物由用户继续，不在这里重复提交或自动恢复。
        try {
          const snapshot = await designCall<CanvasGetResponse>('canvas_get', { sessionId })
          if (epoch === generationEpoch) set(state => ({ imageGenerationTasks: { ...state.imageGenerationTasks, [sessionId]: snapshot.generationTasks?.filter(task => task.request.kind === 'image' && task.blocked && task.sourcePath) ?? [] } }))
        } catch {}
      }
      throw error
    }
  },
  undo: sessionId => moveHistory(sessionId, 'undo'),
  redo: sessionId => moveHistory(sessionId, 'redo'),
  select: (sessionId, nodeIds = [], focusedNodeId) => {
    const selection = { nodeIds: [...new Set(nodeIds)], ...(focusedNodeId && nodeIds.includes(focusedNodeId) ? { focusedNodeId } : {}) }
    if (!sameSelection(get().selected[sessionId], selection)) selectionRevisions.set(sessionId, (selectionRevisions.get(sessionId) ?? 0) + 1)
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
    const composite = operations.find(item => item.type === 'node.create' && item.node.type === 'image' && !item.node.compositeError && isCompositeImage(item.node))
    const nodeId = composite?.type === 'node.create' && !get().selected[sessionId]?.nodeIds.length ? composite.node.id : undefined
    recordNodeRevisions(sessionId, affectedNodeIds(get().documents[sessionId], operation), document.updatedAt)
    const nextDocument = applyPending(sessionId, mergeMediaDocument(sessionId, get().documents[sessionId], { document }))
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
    generationEpoch++
    pendingApplies.clear()
    applyQueues.clear()
    nodeRevisions.clear()
    selectionRevisions.clear()
    set({ documents: {}, loading: {}, processing: {}, generating: {}, activity: {}, agentProcessing: {}, videoGenerationTasks: {}, imageGenerationTasks: {}, splitting: {}, errors: {}, selected: {}, imageGenerationModels: {}, jury: {}, past: {}, future: {} })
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

async function moveHistory(sessionId: string, direction: 'undo' | 'redo'): Promise<void> {
  if (applyQueues.has(sessionId)) return
  const epoch = generationEpoch
  const from = direction === 'undo' ? 'past' : 'future'
  const to = direction === 'undo' ? 'future' : 'past'
  const state = useDesignCanvas.getState()
  const entry = state[from][sessionId]?.at(-1)
  const document = state.documents[sessionId]
  if (!entry || !document || operationBlocked(state, sessionId, entry[direction])) return

  const original = direction === 'undo' ? preserveGroupMembers(document, entry.undo) : entry.redo
  const operation = storyboardHistoryOperation(document, entry, original, direction)
  const task = Promise.resolve().then(async () => {
    if (epoch !== generationEpoch || operationBlocked(useDesignCanvas.getState(), sessionId, operation)) return
    const result = await designCall<CanvasApplyResponse>('canvas_apply', { sessionId, operation, expectedRevision: document.revision ?? 0 })
    if (epoch !== generationEpoch) return
    useDesignCanvas.setState(current => ({
      documents: { ...current.documents, [sessionId]: applyPending(sessionId, mergeMediaDocument(sessionId, current.documents[sessionId], result)) },
      [from]: { ...current[from], [sessionId]: (current[from][sessionId] ?? []).filter(item => item !== entry) },
      [to]: { ...current[to], [sessionId]: [...(current[to][sessionId] ?? []), entry] },
    }))
  })
  applyQueues.set(sessionId, task)
  try {
    await task
  } catch (error) {
    if (epoch === generationEpoch && errorMessage(error) === 'canvas_revision_conflict') await useDesignCanvas.getState().resync(sessionId).catch(() => {})
    throw error
  } finally {
    if (applyQueues.get(sessionId) === task) applyQueues.delete(sessionId)
  }
}

function storyboardHistory(before: CanvasDocument | undefined, after: CanvasDocument): HistoryEntry['storyboards'] {
  return before?.nodes.flatMap(node => {
    if (node.type !== 'text' || node.production?.kind !== 'storyboard') return []
    const next = after.nodes.find(next => next.id === node.id)
    if (next?.type !== 'text' || next.production?.kind !== 'storyboard' || JSON.stringify(node.production) === JSON.stringify(next.production)) return []
    return [{ rootId: node.id, before: structuredClone(node.production), after: structuredClone(next.production) }]
  })
}

function storyboardHistoryOperation(document: CanvasDocument, entry: HistoryEntry, operation: CanvasOperation, direction: 'undo' | 'redo'): CanvasOperation {
  const patches: Exclude<CanvasOperation, { type: 'node.batch' }>[] = []
  const comparable = ({ revision: _revision, confirmation: _confirmation, ...value }: CanvasProduction) => JSON.stringify(value)
  for (const snapshot of entry.storyboards ?? []) {
    const root = document.nodes.find(node => node.id === snapshot.rootId)
    const expected = direction === 'undo' ? snapshot.after : snapshot.before
    if (root?.type !== 'text' || !root.production || comparable(root.production) !== comparable(expected)) throw new Error('canvas_storyboard_history_conflict')
    const production = structuredClone(direction === 'undo' ? snapshot.before : snapshot.after)
    production.revision = root.production.revision + 1
    delete production.confirmation
    patches.push({ type: 'node.update', nodeId: root.id, patch: { type: 'text', production } })
  }
  return patches.length ? { type: 'node.batch', operations: [...(operation.type === 'node.batch' ? operation.operations : [operation]), ...patches] } : operation
}

function inverse(document: CanvasDocument, operation: CanvasOperation): CanvasOperation | undefined {
  if (operation.type === 'node.batch') {
    const operations: Exclude<CanvasOperation, { type: 'node.batch' }>[] = []
    let current = document
    for (const item of operation.operations) {
      const value = inverse(current, item)
      if (!value) return undefined
      operations.unshift(...(value.type === 'node.batch' ? value.operations : [value]))
      current = simulate(current, item)
    }
    return { type: 'node.batch', operations }
  }
  if (operation.type === 'node.create') return { type: 'node.delete', nodeId: operation.node.id }
  const node = document.nodes.find(item => item.id === operation.nodeId)
  if (!node) return undefined
  if (operation.type === 'node.delete') {
    if (node.type === 'group') return { type: 'node.batch', operations: [node, ...document.nodes.filter(item => item.groupId === node.id)].map(item => ({ type: 'node.create', node: item })) }
    return { type: 'node.create', node }
  }
  if (operation.type === 'node.move') return { type: 'node.move', nodeId: node.id, x: node.x, y: node.y }
  if (operation.type === 'node.resize') return { type: 'node.resize', nodeId: node.id, width: node.width, height: node.height }
  if (operation.type === 'node.reorder') return { type: 'node.reorder', nodeId: node.id, zIndex: node.zIndex }
  const patch = Object.fromEntries(Object.keys(operation.patch).filter(key => key !== 'type').map(key => [key, (node as unknown as Record<string, unknown>)[key] ?? null]))
  return { type: 'node.update', nodeId: node.id, patch: { type: node.type, ...patch } as never }
}

/**
 * 撤销条目是操作当时算好的：它只脱出那次分组选中的成员，再删除分组节点。
 * 分组之后又加入的成员（例如 Agent 继续往分镜组里补分镜）不属于这次操作，
 * 却会被删除分组的级联一并删掉，所以删除前先让仍挂在组上的成员脱组。
 * 只用于撤销方向：那里的删分组都是撤销自己在清理它新建的分组；
 * 重做的删分组是用户原本就要删的内容，保持级联删除。
 */
function preserveGroupMembers(document: CanvasDocument, operation: CanvasOperation): CanvasOperation {
  if (operation.type === 'node.batch') {
    const operations: Exclude<CanvasOperation, { type: 'node.batch' }>[] = []
    let current = document
    for (const item of operation.operations) {
      const next = preserveGroupMembers(current, item)
      operations.push(...(next.type === 'node.batch' ? next.operations : [next]))
      current = simulate(current, item)
    }
    return { type: 'node.batch', operations }
  }
  if (operation.type !== 'node.delete') return operation
  const target = document.nodes.find(node => node.id === operation.nodeId)
  if (target?.type !== 'group') return operation
  const members = document.nodes.filter(node => node.groupId === target.id)
  if (!members.length) return operation
  return { type: 'node.batch', operations: [
    ...members.map(node => ({ type: 'node.update' as const, nodeId: node.id, patch: { type: node.type, groupId: null } })),
    operation,
  ] }
}

function replayOperation(operation: CanvasOperation): CanvasOperation {
  if (operation.type === 'node.batch') return { ...operation, operations: operation.operations.map(item => replayOperation(item) as typeof item) }
  if (operation.type !== 'node.resize') return operation
  const { userInitiated: _userInitiated, ...replay } = operation
  return replay
}

function simulate(document: CanvasDocument, operation: Exclude<CanvasOperation, { type: 'node.batch' }>): CanvasDocument {
  if (operation.type === 'node.create') return { ...document, nodes: [...document.nodes.filter(node => node.id !== operation.node.id), operation.node] }
  if (operation.type === 'node.delete') return { ...document, nodes: document.nodes.filter(node => node.id !== operation.nodeId && node.groupId !== operation.nodeId) }
  const target = document.nodes.find(node => node.id === operation.nodeId)
  const remembersSize = operation.type === 'node.resize' && operation.userInitiated && target && target.type !== 'group' && (target.width !== operation.width || target.height !== operation.height)
  const containerLongEdges = remembersSize ? { ...document.containerLongEdges, [target.type]: Math.max(operation.width, operation.height) } : document.containerLongEdges
  return { ...document, ...(containerLongEdges ? { containerLongEdges } : {}), nodes: document.nodes.map(node => {
    if ((operation.type === 'node.move' || operation.type === 'node.update') && target?.type === 'group' && node.groupId === target.id) {
      const next = updateNode(target, operation)
      return { ...node, x: node.x + next.x - target.x, y: node.y + next.y - target.y }
    }
    return node.id !== operation.nodeId ? node : updateNode(node, operation)
  }) }
}
function updateNode(node: CanvasNode, operation: Exclude<CanvasOperation, { type: 'node.batch' | 'node.create' | 'node.delete' }>): CanvasNode {
  if (operation.type === 'node.move') return { ...node, x: operation.x, y: operation.y }
  if (operation.type === 'node.resize') return { ...node, width: operation.width, height: operation.height }
  if (operation.type === 'node.reorder') return { ...node, zIndex: operation.zIndex }
  const next = { ...node, ...operation.patch } as CanvasNode & Record<string, unknown>
  for (const [key, value] of Object.entries(operation.patch)) if (value === null) delete next[key]
  return next
}
