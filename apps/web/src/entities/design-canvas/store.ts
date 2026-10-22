import { create } from 'zustand'
import { productionVideoInput, type CanvasProduction, productionQuestionMatches, sameProductionRevisionFrame, type ProductionRevisionFrameInput, DESIGN_MEDIA_STAGES, type CanvasApplyResponse, type CanvasChangedNotification, type CanvasActivityNotification, type CanvasDocument, type CanvasGenerationInput, type CanvasGenerationTask, type CanvasGetResponse, type CanvasJuryResult, type CanvasMediaImportSource, type CanvasMediaProgressNotification, type CanvasMediaRequest, type CanvasMediaResponse, type CanvasNode, type CanvasOperation, type CanvasSelection, type ImageCanvasNode, type MediaProjectCanvasNode, type MediaProjectKind } from '@monkeyai/protocol'
import { designCall, DESIGN_MEDIA_TIMEOUT_MS } from '@/services/design'
import { errorMessage } from '@/shared/errors'
import { canvasOperationNodeIds } from './activity'

// 画布视图：文档、选区、撤销重做与媒体处理的进行状态。读写都经设计能力（services/design）；
// 别的窗口或 Agent 的改动经设计能力的通知进来（changed、juryChanged）；通知流断过时由 resync 补读。

interface HistoryEntry { undo: CanvasOperation; redo: CanvasOperation; storyboards?: Array<{ rootId: string; before: CanvasProduction; after: CanvasProduction }> }
interface VideoGenerationTask { request: Extract<CanvasGenerationInput, { kind: 'video' }>; status: 'running' | 'checking' | 'waiting' | 'unconfirmed' | 'failed'; error?: string; progress?: string }
type ProcessingNodes = Record<string, true>
function videoFailureStatus(reason: string, accepted = false): 'unconfirmed' | 'failed' {
  if (/^media_video_generation_(?:timeout|unknown)(?::|$)/.test(reason)) return 'unconfirmed'
  return accepted && !/^media_video_generation_(?:failed|expired)(?::|$)|^canvas_generation_(?:target_changed|writeback_conflict)$/.test(reason) ? 'unconfirmed' : 'failed'
}
interface ImageTask { nodeId: string; action: 'extract_layers' | 'remove_background' | 'upscale' | 'repair' | 'erase'; status: 'running' | 'failed'; progress?: CanvasMediaProgressNotification; error?: string; prompt?: string }
const selectionSyncs = new Map<string, Promise<void>>()
interface PendingApply { id: number; operation: CanvasOperation }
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
interface PreparedProductionQuestion { questions: Array<ProductionQuestions[number] & { multiSelect: boolean }>; saveAnswer(answers: ProductionAnswers): Promise<void> }
const changedProductionQuestion = (message = '制作确认已变化，本次回答尚未保存，请取消并重新核对最新内容') => Object.assign(new Error(message), { code: 'production_confirmation_changed' })
// 仅参数设置允许按唯一题头与完整选项集找回Host原题；展示前还原题干，实际保存仍严格匹配。付费/验收确认不放宽身份。
const sameProductionQuestionIdentity = (expected: ProductionQuestions[number], actual: ProductionQuestions[number], settings = false) => expected.header === actual.header && (settings || expected.question === actual.question) && Boolean(expected.multiSelect) === Boolean(actual.multiSelect) && expected.options.length === actual.options.length && expected.options.every(option => actual.options.filter(candidate => candidate.label === option.label).length === 1)
const productionRevisionFrames = new Map<string, { confirmationId: string; frames: Array<{ frame: ProductionRevisionFrameInput; data_url: string }> }>()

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
  videoGenerationTasks: Record<string, Record<string, VideoGenerationTask | undefined> | undefined>
  retryVideoGeneration(sessionId: string, nodeId: string): Promise<void>
  splitting: Record<string, Record<string, ImageTask> | undefined>
  split(sessionId: string, nodeId: string, retry?: boolean, action?: 'extract_layers' | 'remove_background' | 'upscale' | 'repair', prompt?: string): Promise<void>
  erase(sessionId: string, nodeId: string, strokes: Array<{ points: Array<{ x: number; y: number }>; radius: number }>): Promise<void>
  errors: Record<string, string | undefined>
  selected: Record<string, CanvasSelection | undefined>
  jury: Record<string, CanvasJuryResult | undefined>
  past: Record<string, HistoryEntry[] | undefined>
  future: Record<string, HistoryEntry[] | undefined>
  importImage(sessionId: string, input: { groupId?: string; name: string; dataUrl: string; x: number; y: number; width?: number; height?: number }): Promise<void>
  importVideo(sessionId: string, input: { groupId?: string; name: string; x: number; y: number; width: number; height: number; durationMs: number } & CanvasMediaImportSource, options?: { select?: boolean }): Promise<string | undefined>
  importAudio(sessionId: string, input: { groupId?: string; name: string; x: number; y: number; durationMs: number } & CanvasMediaImportSource, options?: { select?: boolean }): Promise<string | undefined>
  appendMediaProject(sessionId: string, input: { nodeId: string; kind: 'video' | 'audio'; name: string; dataUrl: string; durationMs: number }): Promise<void>
  appendVideoImage(sessionId: string, input: { nodeId: string; name: string; dataUrl: string; durationMs?: number }): Promise<void>
  appendVideoImages(sessionId: string, input: { nodeId: string; images: Array<{ imageNodeId?: string; name?: string; dataUrl?: string; expandGif?: boolean }>; durationMs?: number }): Promise<void>
  expandGifTimeline(sessionId: string, input: { nodeId: string; startMs?: number }): Promise<{ frameCount: number; originalFrameCount: number; durationMs: number; sampled: boolean }>
  createImage(sessionId: string, input: { groupId?: string; x: number; y: number; width: number; height: number }): Promise<string | undefined>
  createVideo(sessionId: string, input: { groupId?: string; x: number; y: number; width: number; height: number }): Promise<string | undefined>
  createMediaProject(sessionId: string, input: { groupId?: string; projectKind: MediaProjectKind; x: number; y: number; width: number; height: number }): Promise<string | undefined>
  createText(sessionId: string, input: { groupId?: string; x: number; y: number; width: number; height: number; fontSize?: number }): Promise<string | undefined>
  createHtml(sessionId: string, input: { groupId?: string; x: number; y: number; width: number; height: number }): Promise<string | undefined>
  production(sessionId: string, request: { root_id: string; action: 'create_storyboards' | 'prepare_video_plan' | 'create_project' | 'approve' | 'set_duration' | 'prepare_confirmation' | 'answer_confirmation' | 'select_segment'; group_id?: string; confirmation_kind?: 'video_settings'; job_id?: string; confirmation_id?: string; revision_frames?: Array<{ side: 'first' | 'last'; frame: ProductionRevisionFrameInput; data_url: string }>; answers?: ProductionAnswers; target_duration_ms?: number; operation_id?: string; project_id?: string; node_ids?: string[]; title?: string; expected_source_content?: string; expected_revision?: number; job_ids?: string[] }): Promise<CanvasDocument>
  cacheProductionRevisionFrames(sessionId: string, confirmationId: string, frames: Array<{ frame: ProductionRevisionFrameInput; data_url: string }>): void
  releaseProductionRevisionFrames(sessionId: string, confirmationId: string): void
  prepareProductionQuestion(sessionId: string, questions: ProductionQuestions): Promise<PreparedProductionQuestion>
  answerProductionQuestion(sessionId: string, questions: ProductionQuestions, answers: ProductionAnswers, binding?: ProductionQuestionBinding): Promise<void>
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
  documents: {}, loading: {}, processing: {}, generating: {}, activity: {}, agentProcessing: {}, videoGenerationTasks: {}, splitting: {}, errors: {}, selected: {}, jury: {}, past: {}, future: {},
  activityChanged: value => set(state => (state.activity[value.sessionId]?.revision ?? -1) > value.revision ? state : { activity: { ...state.activity, [value.sessionId]: value } }),
  setAgentBusyNodes: (sessionId, nodeIds) => set(state => ({ agentProcessing: { ...state.agentProcessing, [sessionId]: Object.fromEntries(nodeIds.map(id => [id, true as const])) } })),
  isNodeBusy: (sessionId, nodeId) => {
    const state = get()
    const nodes = state.documents[sessionId]?.nodes ?? []
    const node = nodes.find(item => item.id === nodeId)
    const family = node?.type === 'group' ? nodes.filter(item => item.id === nodeId || item.groupId === nodeId) : nodes.filter(item => item.id === nodeId || node?.groupId && item.id === node.groupId)
    return family.some(item => Boolean(item.locked || item.type === 'html' && item.draft || state.processing[sessionId]?.[item.id] || state.generating[sessionId]?.[item.id] || state.agentProcessing[sessionId]?.[item.id] || state.activity[sessionId]?.tasks.some(task => task.nodeId === item.id)))
  },
  cacheProductionRevisionFrames: (sessionId, confirmationId, frames) => {
    const document = get().documents[sessionId], root = document?.nodes.find(root => root.type === 'text' && root.production?.confirmation?.id === confirmationId)
    if (root?.type !== 'text' || root.production?.confirmation?.kind !== 'segment_revision') return
    const expected = root.production.confirmation.revisionFrames ?? []
    if (expected.length !== frames.length || expected.some(input => !frames.some(frame => sameProductionRevisionFrame(input, frame.frame)))) return
    productionRevisionFrames.set(sessionId, { confirmationId, frames: structuredClone(frames) })
  },
  releaseProductionRevisionFrames: (sessionId, confirmationId) => { if (productionRevisionFrames.get(sessionId)?.confirmationId === confirmationId) productionRevisionFrames.delete(sessionId) },
  prepareProductionQuestion: async (sessionId, questions) => {
    const epoch = generationEpoch
    const captured = structuredClone(questions)
    const bind = (document?: CanvasDocument) => {
      const roots = document?.nodes.filter(node => node.type === 'text' && node.production?.confirmation?.questions.length === captured.length && node.production.confirmation.questions.every(expected => captured.some(actual => sameProductionQuestionIdentity(expected, actual, node.production!.confirmation!.kind === 'video_settings')))) ?? []
      if (roots.length > 1) throw new Error('制作确认来源不唯一，请取消并让 Agent 重新读取制作记录')
      const root = roots[0]
      return root?.type === 'text' ? { rootId: root.id, confirmationId: root.production!.confirmation!.id, questions: captured.map(actual => structuredClone(root.production!.confirmation!.questions.find(expected => sameProductionQuestionIdentity(expected, actual, root.production!.confirmation!.kind === 'video_settings'))!)) } : undefined
    }
    const displayed = bind(get().documents[sessionId])
    const { document } = await designCall<CanvasGetResponse>('canvas_get', { sessionId })
    if (epoch !== generationEpoch) throw new Error('制作操作已失效，请重新打开会话')
    const latest = bind(document)
    if (displayed && (!latest || latest.rootId !== displayed.rootId || latest.confirmationId !== displayed.confirmationId) || !latest && document.nodes.some(node => node.type === 'text' && node.production?.confirmation?.questions.some(expected => captured.some(actual => expected.header === actual.header)))) throw changedProductionQuestion()
    const current = get().documents[sessionId]
    const newer = current && (current.updatedAt > document.updatedAt || current.nodes.some(node => node.type === 'text' && node.production && document.nodes.some(incoming => incoming.id === node.id && incoming.type === 'text' && (incoming.production?.revision ?? -1) < node.production!.revision)))
    if (newer && latest) throw changedProductionQuestion()
    if (!newer) set(state => ({ documents: { ...state.documents, [sessionId]: applyPending(sessionId, mergeMediaDocument(sessionId, state.documents[sessionId], { document })) } }))
    const canonical = (latest?.questions ?? captured).map(question => ({ ...question, multiSelect: Boolean(question.multiSelect) }))
    return {
      questions: canonical,
      saveAnswer: async answers => {
        if (epoch !== generationEpoch) throw new Error('制作操作已失效，请重新打开会话')
        await get().answerProductionQuestion(sessionId, canonical, answers, latest)
      },
    }
  },
  answerProductionQuestion: async (sessionId, questions, answers, binding) => {
    const epoch = generationEpoch
    const { document } = await designCall<CanvasGetResponse>('canvas_get', { sessionId })
    if (epoch !== generationEpoch) throw new Error('制作操作已失效，请重新打开会话')
    const matches = document.nodes.filter(node => node.type === 'text' && node.production?.confirmation?.questions.every(expected => questions.some(actual => productionQuestionMatches(expected, actual))))
    if (!matches.length) {
      if (binding || document.nodes.some(node => node.type === 'text' && node.production?.confirmation?.questions.some(expected => questions.some(actual => expected.header === actual.header)))) throw changedProductionQuestion()
      return
    }
    if (matches.length !== 1) throw new Error('制作确认来源不唯一，请取消并让 Agent 重新读取制作记录')
    const root = matches[0]!
    if (root.type !== 'text') return
    const confirmation = root.production!.confirmation!
    if (binding && (root.id !== binding.rootId || confirmation.id !== binding.confirmationId)) throw changedProductionQuestion()
    const approvingImage = confirmation.kind === 'image_review' && confirmation.questions.some(question => answers.some(answer => !answer.custom && answer.question === question.question && answer.selected.some(label => label === question.options[0]!.label || label === '只采用，暂不生成')))
    const displayedRoot = get().documents[sessionId]?.nodes.find(node => node.id === root.id)
    if (approvingImage && (displayedRoot?.type !== 'text' || displayedRoot.production?.confirmation?.id !== confirmation.id)) throw new Error('实际验收图片尚未就绪，请等待图片显示后再确认；也可以暂不确认。')
    let revisionFrames: Array<{ side: 'first' | 'last'; frame: ProductionRevisionFrameInput; data_url: string }> | undefined
    if (confirmation.kind === 'segment_revision' && answers.some(answer => !answer.custom && answer.question === confirmation.questions[0]!.question && answer.selected.includes(confirmation.questions[0]!.options[0]!.label))) {
      const expected = confirmation.revisionFrames ?? [], cached = productionRevisionFrames.get(sessionId)
      if (expected.length && (!cached || cached.confirmationId !== confirmation.id || expected.some(input => {
        const job = root.production!.jobs.find(job => job.id === input.jobId), current = job && productionVideoInput(root.production!, job, document.nodes)
        return !current || !sameProductionRevisionFrame(input, { ...input, input: current }) || !cached.frames.some(frame => sameProductionRevisionFrame(input, frame.frame))
      }))) throw new Error('修订首尾的实际入点帧尚未就绪或素材已变化，请重新读取后确认')
      revisionFrames = (cached?.confirmationId === confirmation.id ? cached.frames : []).map(frame => ({ ...frame, side: frame.frame.side }))
    }
    try {
      const saved = await get().production(sessionId, { root_id: root.id, action: 'answer_confirmation', confirmation_id: confirmation.id, expected_revision: confirmation.revision, answers, ...(revisionFrames ? { revision_frames: revisionFrames } : {}) })
      const savedRoot = saved.nodes.find(node => node.id === root.id)
      if (savedRoot?.type !== 'text' || !savedRoot.production || savedRoot.production.revision <= confirmation.revision || savedRoot.production.confirmation?.id === confirmation.id) throw new Error('制作服务未返回已保存的确认状态，请保留当前问题并重试')
      get().releaseProductionRevisionFrames(sessionId, confirmation.id)
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error)
      const hints: Array<[string, string]> = [
        ['production_revision_conflict', '制作版本已变化，本次确认尚未保存。请取消，让 Agent 重新读取后确认。'],
        ['production_confirmation_changed', '文稿或素材已变化，本次确认尚未保存。请取消并重新核对最新内容。'],
        ['production_video_parameter_combination_unsupported', '当前模型不支持这组比例和分辨率，请调整组合后重试；参数尚未保存。'],
        ['production_video_capabilities_changed', '所选模型或能力已变化，请取消并重新确认当前支持的参数。'],
        ['production_segment_start_changed', '本段起始选项或待生成内容已更新，本次选择尚未保存。请取消后重新读取最新选项；不会自动生成或重复收费。'],
        ['production_video_setting_invalid', '所填参数不在当前模型支持范围内，请使用题目列出的支持值。'],
      ]
      const hint = hints.find(([code]) => message.includes(code))
      if (hint && ['production_revision_conflict', 'production_confirmation_changed', 'production_segment_start_changed'].includes(hint[0])) throw changedProductionQuestion(hint[1])
      throw new Error(hint?.[1] ?? `确认未保存：${message}`, { cause: error })
    }
  },
  production: async (sessionId, request) => {
    const epoch = generationEpoch
    const result = await designCall<CanvasApplyResponse>('canvas_production', { sessionId, ...request })
    if (epoch !== generationEpoch) throw new Error('制作操作已失效，请重新打开会话')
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
      if (known.id === result.document.id && result.document.updatedAt <= known.updatedAt) return current
      return { documents: { ...current.documents, [sessionId]: applyPending(sessionId, mergeMediaDocument(sessionId, current.documents[sessionId], result)) }, errors: { ...current.errors, [sessionId]: undefined } }
    })
    if (result.activity) get().activityChanged(result.activity)
    get().restoreGenerations(sessionId, result.generationTasks)
    await get().syncSelection(sessionId)
  },
  restoreGenerations: (sessionId, tasks) => {
    for (const task of tasks ?? []) {
      const { nodeId } = task.request
      const document = get().documents[sessionId]
      const node = document?.nodes.find(item => item.id === nodeId)
      if (!node || node.locked || node.type !== task.request.kind || get().processing[sessionId]?.[nodeId]) continue
      // 制作视频的恢复和付费重试仍由制作记录驱动，不转成自由生成任务。
      if (document?.nodes.some(root => root.type === 'text' && (task.request.kind === 'video' && root.production?.jobs.some(job => job.kind === 'video' && job.nodeId === nodeId) || root.production?.revisions?.some(revision => revision.baseJobs.some(job => job.nodeId === nodeId && job.submitted))))) continue
      if (task.resumable && !/^media_(?:video_)?generation_unknown(?::|$)/.test(task.error ?? '')) {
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
    const pending: PendingApply = { id: ++nextApplyId, operation }
    pendingApplies.set(sessionId, [...(pendingApplies.get(sessionId) ?? []), pending])
    if (before) set(state => ({ documents: { ...state.documents, [sessionId]: applyLocally(before, operation) } }))

    const previous = applyQueues.get(sessionId) ?? Promise.resolve()
    const task = previous.catch(() => {}).then(async () => {
      try {
        if (operationBlocked(get(), sessionId, operation)) throw new Error('canvas_node_busy')
        const result = await designCall<{ document: CanvasDocument }>('canvas_apply', { sessionId, operation })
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
  split: async (sessionId, nodeId, retry = false, action = 'extract_layers', prompt?: string) => {
    if (get().isNodeBusy(sessionId, nodeId)) return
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
      processing: { ...state.processing, [sessionId]: processingNodes(state.processing[sessionId], [copy.id], true) },
      splitting: { ...state.splitting, [sessionId]: imageTasks(state.splitting[sessionId], copy.id, task) },
    }))
    try {
      if (!retry) await get().apply(sessionId, { type: 'node.create', node: copy })
      get().select(sessionId, [copy.id], copy.id)
      await get().media(sessionId, { nodeId: copy.id, action, replaceNodeId: copy.id, ...(subject ? { prompt: subject } : {}) })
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
  erase: async (sessionId, nodeId, strokes) => {
    if (get().isNodeBusy(sessionId, nodeId)) return
    const document = get().documents[sessionId]
    const source = document?.nodes.find(node => node.id === nodeId)
    if (!source || source.type !== 'image' || source.locked) return
    const copy = { ...source, layerGroupId: undefined, layerKind: undefined, id: crypto.randomUUID(), title: `${source.title ?? '图片'} · 消除副本`, x: source.x + source.width + 40, zIndex: Math.max(0, ...document!.nodes.map(node => node.zIndex)) + 1 }
    set(state => ({
      processing: { ...state.processing, [sessionId]: processingNodes(state.processing[sessionId], [copy.id], true) },
      splitting: { ...state.splitting, [sessionId]: imageTasks(state.splitting[sessionId], copy.id, { nodeId: copy.id, action: 'erase', status: 'running' }) },
    }))
    try {
      await get().apply(sessionId, { type: 'node.create', node: copy })
      get().select(sessionId, [copy.id], copy.id)
      await get().media(sessionId, { nodeId: copy.id, action: 'erase', strokes, replaceNodeId: copy.id })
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
              const labels: Record<string, string> = { pending: '后端任务排队中', running: '后端任务处理中', succeeded: '正在下载视频结果' }
              const message = progress.message
              if (message && message in labels) accepted = true
              set(state => ({ videoGenerationTasks: { ...state.videoGenerationTasks, [sessionId]: { ...state.videoGenerationTasks[sessionId], [nodeId]: { ...task, progress: message ? labels[message] ?? (message.startsWith('正在重试') ? message : undefined) : undefined } } } }))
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
          set(state => ({ videoGenerationTasks: { ...state.videoGenerationTasks, [sessionId]: { ...state.videoGenerationTasks[sessionId], [nodeId]: { ...task, status: 'waiting', progress: '尚未确认生成结果，30 秒后继续查询原任务' } } } }))
          await new Promise(resolve => setTimeout(resolve, 30_000))
          if (epoch !== generationEpoch) return
          const node = get().documents[sessionId]?.nodes.find(node => node.id === nodeId)
          if (!node || node.type !== 'video' || node.source !== (original && 'source' in original ? original.source : undefined)) throw new Error('canvas_generation_target_changed')
          if (node.locked) throw new Error('canvas_generation_target_locked')
          resume = true
          set(state => ({ videoGenerationTasks: { ...state.videoGenerationTasks, [sessionId]: { ...state.videoGenerationTasks[sessionId], [nodeId]: { ...task, status: 'checking', progress: '正在查询原视频任务，不会重新提交生成' } } } }))
        }
      }
      if (epoch !== generationEpoch) return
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
      throw error
    }
  },
  undo: async (sessionId) => {
    if (applyQueues.has(sessionId)) return
    const entry = get().past[sessionId]?.at(-1)
    if (!entry) return
    const document = get().documents[sessionId]
    const operation = document ? storyboardHistoryOperation(document, entry, preserveGroupMembers(document, entry.undo), 'undo') : entry.undo
    if (operationBlocked(get(), sessionId, operation)) return
    const task = Promise.resolve().then(async () => {
      if (operationBlocked(get(), sessionId, operation)) return
      const result = await designCall<{ document: CanvasDocument }>('canvas_apply', { sessionId, operation })
      set(state => ({ documents: { ...state.documents, [sessionId]: applyPending(sessionId, mergeMediaDocument(sessionId, state.documents[sessionId], result)) }, past: { ...state.past, [sessionId]: (state.past[sessionId] ?? []).filter(item => item !== entry) }, future: { ...state.future, [sessionId]: [...(state.future[sessionId] ?? []), entry] } }))
    })
    applyQueues.set(sessionId, task)
    try { await task } finally { if (applyQueues.get(sessionId) === task) applyQueues.delete(sessionId) }
  },
  redo: async (sessionId) => {
    if (applyQueues.has(sessionId)) return
    const entry = get().future[sessionId]?.at(-1)
    if (!entry || operationBlocked(get(), sessionId, entry.redo)) return
    const task = Promise.resolve().then(async () => {
      if (operationBlocked(get(), sessionId, entry.redo)) return
      const document = get().documents[sessionId]
      const operation = document ? storyboardHistoryOperation(document, entry, entry.redo, 'redo') : entry.redo
      const result = await designCall<{ document: CanvasDocument }>('canvas_apply', { sessionId, operation })
      set(state => ({ documents: { ...state.documents, [sessionId]: applyPending(sessionId, mergeMediaDocument(sessionId, state.documents[sessionId], result)) }, future: { ...state.future, [sessionId]: (state.future[sessionId] ?? []).filter(item => item !== entry) }, past: { ...state.past, [sessionId]: [...(state.past[sessionId] ?? []), entry] } }))
    })
    applyQueues.set(sessionId, task)
    try { await task } finally { if (applyQueues.get(sessionId) === task) applyQueues.delete(sessionId) }
  },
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
    const composite = operations.find(item => item.type === 'node.create' && item.node.type === 'image' && item.node.title === '合成海报')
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
    productionRevisionFrames.clear()
    pendingApplies.clear()
    applyQueues.clear()
    nodeRevisions.clear()
    selectionRevisions.clear()
    set({ documents: {}, loading: {}, processing: {}, generating: {}, activity: {}, agentProcessing: {}, videoGenerationTasks: {}, splitting: {}, errors: {}, selected: {}, jury: {}, past: {}, future: {} })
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
    if (root?.type !== 'text' || !root.production || comparable(root.production) !== comparable(expected)) throw new Error('分镜已被其他操作修改，不能覆盖当前分镜清单，请重新核对')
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
