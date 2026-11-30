/**
 * [INPUT]: 依赖画布、媒体、恢复协调器、图片状态及 runtime 请求接口。
 * [OUTPUT]: 为 PPTX 校对转发受支持的窗口语言。从创建请求读取可选的标题、首轨名、空白网页语言、图片处理结果与去背景复核标题与 GIF 序列的创建语言。跳过风格与清空系统直接保存到工作区。图片模型在生成前缺失时返回未提交原因。提供设计目录、画布、媒体生成与恢复工具，发布可选功能状态及结构化错误。
 * canvas_apply 在写入快照上核对直接编辑请求携带的画布版本。
 * [POS]: 可信 UI 的 MCP 入口；自动分层先检查图片能力再创建 Agent，图片标题在任务受理后生成，原任务恢复不发起新生成。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
import { canvasCommandContext, checkCanvasRevision, uncommittedRevisionConflict } from './canvas/command-context.ts'
import { pathToFileURL } from 'node:url'
import { ImageModelNotConfiguredError } from './media/errors.ts'
import { isDesktopLocale, desktopLanguageDirection, type DesktopLocale } from '@monkeyai/protocol/desktop-locale'
import { imageCapabilityFailure } from '@monkeyai/protocol'
import { imageProcessing } from './media/image-processing.ts'
import { RequestError } from '@agentclientprotocol/sdk'
import { structuredResult, type ToolContext, type ToolHandler } from '@monkeyai/capability-kit'
import type { Tool } from '@modelcontextprotocol/sdk/types.js'
import { DESIGN_CANVAS_CHANGED, DESIGN_CANVAS_ACTIVITY, DESIGN_STATE_CHANGED, DESIGN_UI_TOOLS, type CanvasMediaImportSource, type CanvasDocument, type CanvasGenerationInput, type CanvasMediaRequest, type CanvasOperation, type DesignCatalogRequest, type DesignResourceRef } from '@monkeyai/protocol'
import type { DesignCanvasService } from './canvas/service.ts'
import { CanvasGenerationService } from './canvas/generation.ts'
import type { CanvasProductionService } from './canvas/production.ts'
import { parseCanvasOperation } from './canvas/store.ts'
import { errorReason } from './canvas/tools.ts'
import { loadDesignCatalog, loadDesignCatalogDetail, type DesignCatalogSource, type McpServerSummary } from './catalog/catalog.ts'
import { selectDesignResource } from './catalog/bundled-resources.ts'
import type { DesignResourceClient } from './catalog/resource-client.ts'
import { runLayerAgent, type RuntimeRequest } from './layers.ts'
import type { MediaService } from './media/media-service.ts'
import type { DesignSessions } from './sessions.ts'
import { designState, persistDesignStyleDecision, persistDesignSystemSelection, resourceRef } from './task/task.ts'

// 给界面的工具（MCP 服务 monkeyai-design，经 runtime 的 /cap 转发）：替代原来的 _monkeyai/design/* ACP 方法，参数同形。
// 画布改动、设计状态变化经通知推给所有界面；分层这类长操作经 MCP 进度通知报告阶段。

const desktopLanguage = (value: unknown) => isDesktopLocale(value) ? value : 'zh-CN'
const session = { sessionId: { type: 'string' } }
const scopedSession = { ...session, groupId: { type: 'string' } }
const nodeScope = (args: Record<string, unknown>): { groupId?: string } => args.groupId === undefined ? {} : { groupId: text(args.groupId, 'invalid_canvas_group') }
const blankNodeSchema = { ...scopedSession, title: { type: 'string' }, x: { type: 'number' }, y: { type: 'number' }, width: { type: 'number' }, height: { type: 'number' } }

function blankNodeInput(args: Record<string, unknown>) {
  return { ...nodeScope(args), title: typeof args.title === 'string' && args.title.trim() ? args.title : undefined,
    x: Number(args.x), y: Number(args.y), width: args.width === undefined ? undefined : Number(args.width), height: args.height === undefined ? undefined : Number(args.height) }
}
const object = (properties: Record<string, object>, required: string[]): Tool['inputSchema'] => ({ type: 'object', properties, required })
const pointSchema = { type: 'object', properties: { x: { type: 'number' }, y: { type: 'number' } }, required: ['x', 'y'] }
const strokeSchema = { type: 'object', properties: { points: { type: 'array', items: pointSchema }, radius: { type: 'number' } }, required: ['points', 'radius'] }
const bezierAnchorSchema = { type: 'object', properties: { point: pointSchema, handleIn: pointSchema, handleOut: pointSchema }, required: ['point'] }
export const UI_TOOLS: Tool[] = [
  { name: 'design_fonts', description: '读取执行端字体', inputSchema: object({}, []) },
  { name: 'canvas_export_pptx', description: '执行端生成并校验 PPTX', inputSchema: object({ ...session, reuseExisting: { type: 'boolean' }, language: { type: 'string' } }, ['sessionId']) },
  { name: 'canvas_render_slide', description: '在执行端截图已提交的演示页面', inputSchema: object({ ...session, nodeId: { type: 'string' } }, ['sessionId', 'nodeId']) },
  { name: 'design_features', description: '检测当前执行端的图片能力，不提交模型任务', inputSchema: object({}, []) },
  { name: 'design_catalog', description: '模板、视觉风格与设计系统目录', inputSchema: object({ designType: { type: 'string' }, query: { type: 'string' }, mode: { type: 'string' }, category: { type: 'string' }, resource: { type: 'string' }, context: { type: 'string' } }, []) },
  { name: 'design_catalog_detail', description: '模板详情（完整提示词）', inputSchema: object({ id: { type: 'string' } }, ['id']) },
  { name: 'design_state', description: '设计会话的状态：创建时的选择与之后的风格选择', inputSchema: object(session, ['sessionId']) },
  { name: 'design_style_decision', description: '记录所有设计任务的风格选择或清除；网页原型与 PPTX 首次生成前也用作风格门禁', inputSchema: object({ ...session, decision: { type: 'string', enum: ['selected', 'skipped'] }, styleRef: { type: 'object' } }, ['sessionId', 'decision']) },
  { name: 'design_system_set', description: '选择或清除当前设计系统并物化完整规范包', inputSchema: object({ ...session, designSystemRef: { type: 'object' } }, ['sessionId']) },
  { name: 'canvas_production', description: '创建分镜方案、保存分镜组的视频制作方案请求，或可信保存分镜采用与片长回答；不提供媒体生成编排。', inputSchema: object({ ...session, root_id: { type: 'string' }, group_id: { type: 'string' }, operation_id: { type: 'string' }, project_id: { type: 'string' }, node_ids: { type: 'array', minItems: 1, maxItems: 200, uniqueItems: true, items: { type: 'string' } }, title: { type: 'string', maxLength: 200 }, expected_source_content: { type: 'string', maxLength: 20000 }, action: { enum: ['create_storyboards', 'prepare_video_plan', 'create_project', 'set_duration', 'prepare_confirmation', 'answer_confirmation'] }, confirmation_kind: { enum: ['duration', 'script_review'] }, job_id: { type: 'string' }, confirmation_id: { type: 'string' }, answers: { type: 'array', items: { type: 'object' }, maxItems: 4 }, target_duration_ms: { type: 'integer', minimum: 1, maximum: 86400000 }, expected_revision: { type: 'integer' } }, ['sessionId', 'root_id', 'action']) },
  { name: 'canvas_get', description: '读取会话的画布', inputSchema: object(session, ['sessionId']) },
  { name: 'canvas_apply', description: '用 Canvas Operation 修改画布', inputSchema: object({ ...session, operation: { type: 'object' }, expectedRevision: { type: 'integer', minimum: 0 } }, ['sessionId', 'operation']) },
  { name: 'canvas_duplicate', description: '复制一个或多个画布容器，并为 HTML 容器复制独立的 Artifact', inputSchema: object({ ...session, nodeIds: { type: 'array', items: { type: 'string' } } }, ['sessionId', 'nodeIds']) },
  { name: 'canvas_select', description: '更新画布选区', inputSchema: object({ ...session, nodeIds: { type: 'array', items: { type: 'string' } }, focusedNodeId: { type: 'string' } }, ['sessionId', 'nodeIds']) },
  { name: 'canvas_selected_sources', description: '选区里可作为附件发给模型的图片：{ name, uri（file://）, canvasNodeId }[]', inputSchema: object({ ...session, nodeIds: { type: 'array', items: { type: 'string' } } }, ['sessionId']) },
  { name: 'canvas_import_image', description: '把拖入的图片存进工作区并建图片节点，可指定容器显示尺寸', inputSchema: object({ ...scopedSession, name: { type: 'string' }, dataUrl: { type: 'string' }, imageUploadId: { type: 'string' }, x: { type: 'number' }, y: { type: 'number' }, width: { type: 'number' }, height: { type: 'number' } }, ['sessionId', 'name', 'x', 'y']) },
  { name: 'canvas_import_video', description: '把上传或已分块写入的视频存进工作区并建视频节点', inputSchema: { ...object({ ...scopedSession, name: { type: 'string' }, dataUrl: { type: 'string' }, uploadId: { type: 'string' }, x: { type: 'number' }, y: { type: 'number' }, width: { type: 'number' }, height: { type: 'number' }, durationMs: { type: 'number' } }, ['sessionId', 'name', 'x', 'y', 'width', 'height', 'durationMs']), oneOf: [{ required: ['dataUrl'] }, { required: ['uploadId'] }] } },
  { name: 'canvas_import_audio', description: '把上传或已分块写入的音频存进工作区并建音频节点', inputSchema: { ...object({ ...scopedSession, name: { type: 'string' }, dataUrl: { type: 'string' }, uploadId: { type: 'string' }, x: { type: 'number' }, y: { type: 'number' }, durationMs: { type: 'number' } }, ['sessionId', 'name', 'x', 'y', 'durationMs']), oneOf: [{ required: ['dataUrl'] }, { required: ['uploadId'] }] } },
  { name: 'canvas_import_extracted_media', description: '把已上传的无声视频和独立音频同时导入画布，失败不创建半份结果', inputSchema: object({ ...scopedSession, video: object({ uploadId: { type: 'string' }, name: { type: 'string' } }, ['uploadId', 'name']), audio: object({ uploadId: { type: 'string' }, name: { type: 'string' } }, ['uploadId', 'name']), x: { type: 'number' }, y: { type: 'number' }, width: { type: 'number' }, height: { type: 'number' }, durationMs: { type: 'number' } }, ['sessionId', 'video', 'audio', 'x', 'y', 'width', 'height', 'durationMs']) },
  { name: 'canvas_upload_status', description: '读取本连接上传的确认偏移', inputSchema: object({ ...session, uploadId: { type: 'string' } }, ['sessionId', 'uploadId']) },
  { name: 'canvas_export_upload', description: '工程导出按块写入工作区；开始、追加或取消，不创建画布容器', inputSchema: object({ ...session, action: { type: 'string', enum: ['begin', 'append', 'cancel'] }, format: { type: 'string', enum: ['mp4', 'webm', 'wav', 'mp3', 'm4a', 'png', 'jpeg', 'webp', 'gif', 'svg'] }, purpose: { type: 'string', enum: ['import'] }, bytes: { type: 'integer' }, uploadId: { type: 'string' }, offset: { type: 'integer' }, data: { type: 'string' } }, ['sessionId', 'action']) },
  { name: 'canvas_append_media_project', description: '把视频或音频追加到媒体工程轨道', inputSchema: { ...object({ ...session, nodeId: { type: 'string' }, kind: { type: 'string', enum: ['video', 'audio'] }, name: { type: 'string' }, dataUrl: { type: 'string' }, uploadId: { type: 'string' }, durationMs: { type: 'number' } }, ['sessionId', 'nodeId', 'kind', 'name', 'durationMs']), oneOf: [{ required: ['dataUrl'] }, { required: ['uploadId'] }] } },
  { name: 'canvas_import_project_source', description: '从工作区或本地上传准备工程媒体资源，不创建画布容器或保存时间轴', inputSchema: { ...object({ ...session, nodeId: { type: 'string' }, kind: { type: 'string', enum: ['video', 'audio', 'image'] }, sourcePath: { type: 'string' }, name: { type: 'string' }, dataUrl: { type: 'string' }, uploadId: { type: 'string' } }, ['sessionId', 'nodeId', 'kind']), oneOf: [{ required: ['sourcePath'] }, { required: ['name', 'dataUrl'] }, { required: ['name', 'uploadId'] }] } },
  { name: 'canvas_append_video_images', description: '批量把图片或已确认展开的 GIF 追加为图片序列，不覆盖真实视频', inputSchema: object({ ...session, language: { type: 'string' }, nodeId: { type: 'string' }, durationMs: { type: 'number', minimum: 20, maximum: 60000 }, images: { type: 'array', minItems: 1, maxItems: 20, items: { type: 'object', properties: { imageNodeId: { type: 'string' }, name: { type: 'string' }, dataUrl: { type: 'string' }, expandGif: { type: 'boolean' } }, additionalProperties: false } } }, ['sessionId', 'nodeId', 'images']) },
  { name: 'canvas_append_video_image', description: '把图片追加为视频容器的时间轴片段', inputSchema: object({ ...session, language: { type: 'string' }, nodeId: { type: 'string' }, name: { type: 'string' }, dataUrl: { type: 'string' }, durationMs: { type: 'number' } }, ['sessionId', 'nodeId', 'name', 'dataUrl']) },
  { name: 'canvas_inspect_gif', description: '读取 GIF 帧数、总时长和循环次数', inputSchema: object({ ...session, nodeId: { type: 'string' } }, ['sessionId', 'nodeId']) },
  { name: 'canvas_expand_gif_timeline', description: '将 GIF 的最多 10 秒区间展开为相邻图片时间轴', inputSchema: object({ ...session, language: { type: 'string' }, nodeId: { type: 'string' }, startMs: { type: 'number' } }, ['sessionId', 'nodeId']) },
  { name: 'canvas_export_video_gif', description: '把视频容器中的图片时间轴导出为 GIF', inputSchema: object({ ...session, language: { type: 'string' }, nodeId: { type: 'string' } }, ['sessionId', 'nodeId']) },
  { name: 'canvas_create_image', description: '在用户指定的位置创建空白图片容器', inputSchema: object({ ...blankNodeSchema }, ['sessionId', 'x', 'y']) },
  { name: 'canvas_create_video', description: '在用户指定的位置创建空白视频容器', inputSchema: object({ ...blankNodeSchema }, ['sessionId', 'x', 'y']) },
  { name: 'canvas_create_media_project', description: '创建空白视频工程或音频工程', inputSchema: object({ ...blankNodeSchema, projectKind: { type: 'string', enum: ['video', 'audio'] }, initialTrackName: { type: 'string' } }, ['sessionId', 'projectKind', 'x', 'y']) },
  { name: 'canvas_create_text', description: '创建可编辑的富文本备忘白板', inputSchema: object({ ...blankNodeSchema, fontSize: { type: 'number', exclusiveMinimum: 0, maximum: 500 } }, ['sessionId', 'x', 'y']) },
  { name: 'canvas_create_html', description: '在用户指定的位置创建可编辑的 HTML 容器', inputSchema: object({ ...blankNodeSchema, language: { type: 'string' } }, ['sessionId', 'x', 'y']) },
  { name: 'canvas_update_html', description: '基于编辑时读取的原始文件内容保存 HTML 容器属性，外部修改时拒绝覆盖', inputSchema: object({ ...session, nodeId: { type: 'string' }, content: { type: 'string' }, expectedContent: { type: 'string' } }, ['sessionId', 'nodeId', 'content', 'expectedContent']) },
  { name: 'canvas_html_image_media', description: '处理 HTML 内关联图片容器的图片资源', inputSchema: object({ ...session, nodeId: { type: 'string' }, assetPath: { type: 'string' }, action: { type: 'string', enum: ['remove_background', 'upscale', 'repair'] } }, ['sessionId', 'nodeId', 'assetPath', 'action']) },
  { name: 'canvas_media', description: '对画布图片执行消除背景、钢笔抠图、分层、超分、修复、裁切、宫格切图或擦除；分层的阶段经 MCP 进度通知报告。消除背景的 prompt 是可选的主体描述，留空则自动判断', inputSchema: object({ ...session, nodeId: { type: 'string' }, action: { type: 'string', enum: ['remove_background', 'extract_layers', 'upscale', 'repair', 'crop', 'pen_cutout', 'grid_slice', 'erase'] }, resultTitle: { type: 'string' }, bestEffortTitle: { type: 'string' }, path: { type: 'array', items: bezierAnchorSchema }, points: { type: 'array', items: pointSchema }, strokes: { type: 'array', items: strokeSchema }, radius: { type: 'number' }, replaceNodeId: { type: 'string' }, prompt: { type: 'string' } }, ['sessionId', 'nodeId', 'action']) },
  { name: 'canvas_generate_media', description: '按画布输入框提交的模型、模式、参考图与参数直接生成媒体并写回指定容器，不经过 Agent。', inputSchema: object({ ...session, nodeId: { type: 'string' }, kind: { type: 'string', enum: ['image', 'video'] }, referenceNodeId: { type: 'string' }, retry: { type: 'boolean', description: '重试上一请求；已完成时取回结果，不再次提交生成。' }, prompt: { type: 'string' }, model: { type: 'string' }, mode: { type: 'string' }, references: { type: 'array', items: { type: 'object' } }, parameters: { type: 'object' } }, ['sessionId', 'nodeId', 'kind', 'prompt', 'parameters']) },
  { name: 'canvas_resume_media', description: '恢复容器原有的图片或视频生成任务，不重新提交生成。', inputSchema: object({ ...session, nodeId: { type: 'string' } }, ['sessionId', 'nodeId']) },
  { name: 'canvas_prepare_pptx', description: '准备已提交的演示文稿页面，返回桌面端可读取的工作区相对清单路径', inputSchema: object(session, ['sessionId']) },
  { name: 'design_resource_media', description: '按资源 ref 与媒体相对路径换取带短期 token 的完整地址；token 只出现在返回的 url 里', inputSchema: { type: 'object', properties: { ref: { type: 'object' }, path: { type: 'string' }, url: { type: 'string' }, refresh: { type: 'boolean' } }, additionalProperties: false } },
]
if (UI_TOOLS.some((tool, index) => tool.name !== DESIGN_UI_TOOLS[index])) throw new Error('design UI tools out of sync with the protocol list')

export interface UiToolOptions {
  generations?: CanvasGenerationService
  production?: CanvasProductionService
  canvas: DesignCanvasService
  media: MediaService
  sessions: DesignSessions
  request: RuntimeRequest
  exportPptx?(sessionId: string, reuseExisting: boolean, language?: DesktopLocale): Promise<unknown>
  renderSlide?(sessionId: string, nodeId: string): Promise<unknown>
  fonts?(): Promise<unknown>
  notify(method: string, params: Record<string, unknown>): void
  /** 用户自己配的 MCP 服务（判断 OhMyInspire 是否连着） */
  mcpServers(): Promise<McpServerSummary[]>
  resolveStyleChoice(sessionId: string): void
  /** 多源设计资源目录（respub / 匿名公开目录 / 服务端快照）。 */
  catalog: DesignCatalogSource
  /** 设计资源客户端：风格/系统物化与媒体 token */
  resources: DesignResourceClient
  /** 当前使用的资源来源：respub 已配置则优先，凭据不可用时用匿名公开目录，其次本地快照，都不可用时用内置资源 */
  source: () => Promise<'respub' | 'ohmyinspire' | 'monkeyai' | 'bundled'>
  /** 内置资源客户端；source 为 bundled 时使用 */
  bundled?: DesignResourceClient
}

const record = (value: unknown): value is Record<string, unknown> => typeof value === 'object' && value !== null && !Array.isArray(value)
const text = (value: unknown, reason: string): string => {
  if (typeof value !== 'string' || !value) throw RequestError.invalidParams({ reason })
  return value
}

function mediaImportSource(args: Record<string, unknown>): CanvasMediaImportSource {
  if (args.uploadId !== undefined && args.dataUrl !== undefined) throw RequestError.invalidParams({ reason: 'invalid_canvas_media_source' })
  return args.uploadId !== undefined ? { uploadId: text(args.uploadId, 'invalid_canvas_export_upload') } : { dataUrl: text(args.dataUrl, 'invalid_canvas_media_source') }
}

function relatedNodeIds(document: CanvasDocument, nodeIds: string[]): string[] {
  const targets = new Set(nodeIds)
  return [...new Set([...nodeIds, ...document.nodes.filter(node => targets.has(node.id) || node.groupId && targets.has(node.groupId)).flatMap(node => [node.id, ...(targets.has(node.id) && node.groupId ? [node.groupId] : [])])])]
}

function operationNodeIds(operation: CanvasOperation): string[] {
  return operation.type === 'node.batch' ? operation.operations.flatMap(operationNodeIds) : [operation.type === 'node.create' ? operation.node.id : operation.nodeId]
}

export function uiTools(options: UiToolOptions): ToolHandler {
  const { canvas, media, sessions, catalog } = options
  const resolveResource = (ref: DesignResourceRef) => selectDesignResource(options, ref)
  canvas.activity.notify = value => options.notify(DESIGN_CANVAS_ACTIVITY, { ...value })
  const changed = (sessionId: string, result: { document: CanvasDocument; operation: CanvasOperation }) =>
    options.notify(DESIGN_CANVAS_CHANGED, { sessionId, canvasId: result.document.id, operation: result.operation, document: result.document })

  const generations = options.generations ?? new CanvasGenerationService(canvas, media, sessions, changed, async (sessionId, prompt, kind) => {
    const result = await options.request<{ title?: string }>('_monkeyai/session/generate-title', { sessionId, prompt, ...(kind === 'image' ? {} : { contentOnly: true }) })
    return typeof result?.title === 'string' ? result.title : undefined
  })

  async function mediaAction(args: Record<string, unknown>, context: ToolContext) {
    const params = args as unknown as CanvasMediaRequest
    const sessionId = text(params.sessionId, 'invalid_session_id'), nodeId = text(params.nodeId, 'invalid_canvas_node_id')
    if (params.action === 'crop' || params.action === 'pen_cutout') {
      const result = await canvas.cropImage(sessionId, nodeId, params.action === 'pen_cutout' ? { path: params.path } : { crop: params.crop, mask: params.mask }, params.resultTitle)
      changed(sessionId, result)
      return { document: result.document, nodeIds: [result.node.id] }
    }
    if (params.action === 'grid_slice') {
      const result = await canvas.sliceImage(sessionId, nodeId, params.columns, params.rows)
      changed(sessionId, result)
      return { document: result.document, nodeIds: result.nodes.map(node => node.id) }
    }
    if (params.action === 'erase') {
      const target = await canvas.imageTarget(sessionId, nodeId, true)
      const generated = await media.eraseRegion(sessionId, { source_path: target.sourcePath, strokes: params.strokes ?? (params.points ? [{ points: params.points, radius: params.radius ?? 0 }] : []) })
      const created = await canvas.createImage(sessionId, { sourcePath: generated.source_path, replaceNodeId: params.replaceNodeId ?? nodeId, replaceOccupied: true, title: params.resultTitle?.trim() || `${target.node.title ?? '图片'} · 智能消除`, x: target.node.x, y: target.node.y, width: target.node.width, height: target.node.height })
      changed(sessionId, created)
      return { document: created.document, nodeIds: [created.node.id] }
    }
    if (params.replaceNodeId && params.replaceNodeId !== nodeId) throw RequestError.invalidParams({ reason: 'invalid_canvas_layer_target' })
    const target = await canvas.imageTarget(sessionId, nodeId, true)
    if (params.action === 'extract_layers') {
      const progress = (value: { stage: 'identifying' | 'generating' | 'compositing'; current?: number; total?: number }) => { void context.progress(value.current ?? 0, value.total, value.stage) }
      if (!params.layers) {
        await media.ensureImageProcessing(false)
        // 没给图层清单：让 Agent 看图规划，它自己调分层与写回画布
        await runLayerAgent({ request: options.request, sessions, context: await sessions.context(sessionId), target: { sourcePath: target.sourcePath, replaceNodeId: nodeId, x: target.node.x, y: target.node.y, width: target.node.width, height: target.node.height, ...(params.prompt?.trim() ? { prompt: params.prompt.trim() } : {}) }, progress })
        const completed = await canvas.get(sessionId)
        const layerNodes = completed.document.nodes.filter(node => node.type === 'image' && node.layerGroupId === nodeId)
        if (!layerNodes.length) throw RequestError.invalidParams({ reason: 'media_layer_extraction_failed' })
        return { document: completed.document, nodeIds: layerNodes.map(node => node.id) }
      }
      const extracted = await media.extractLayers(sessionId, { source_path: target.sourcePath, layers: params.layers }, progress)
      const layers = extracted.layers.flatMap(layer => 'source_path' in layer && typeof layer.source_path === 'string' ? [{ sourcePath: layer.source_path, title: layer.name, kind: layer.kind }] : [])
      if (!layers.length) throw RequestError.invalidParams({ reason: 'media_layer_extraction_failed' })
      progress({ stage: 'compositing' })
      const created = await canvas.createLayerGroup(sessionId, { layers, replaceNodeId: params.replaceNodeId, replaceOccupied: true, x: target.node.x, y: target.node.y, width: target.node.width, height: target.node.height })
      changed(sessionId, created)
      return { document: created.document, nodeIds: created.nodes.map(node => node.id) }
    }
    if (params.action === 'remove_background') {
      // 色键/原生 Alpha 优先；质量不足仍写回尽力处理结果，不另开 Agent 写脚本。
      const subject = params.prompt?.trim()
      const progress = (value: { stage: 'generating' | 'compositing'; current?: number; total?: number }) => { void context.progress(value.current ?? 0, value.total, value.stage) }
      const generated = await media.removeBackground(sessionId, { source_path: target.sourcePath, ...(subject ? { prompt: subject } : {}) }, progress)
      const title = 'cutout_quality' in generated
        ? params.bestEffortTitle?.trim() || `${target.node.title ?? '图片'} · 消除背景（尽力处理）`
        : params.resultTitle?.trim() || `${target.node.title ?? '图片'} · 消除背景`
      const created = await canvas.createImage(sessionId, { sourcePath: generated.source_path, replaceNodeId: params.replaceNodeId ?? nodeId, replaceOccupied: true, title, x: target.node.x, y: target.node.y, width: target.node.width, height: target.node.height })
      changed(sessionId, created)
      return { document: created.document, nodeIds: [created.node.id] }
    }
    const prompt = params.prompt ? { prompt: params.prompt } : {}
    const generated = params.action === 'repair'
      ? await media.repair(sessionId, { source_path: target.sourcePath, ...prompt })
      : params.action === 'upscale'
        ? await media.upscale(sessionId, { source_path: target.sourcePath, scale: 2, ...prompt })
        : (() => { throw RequestError.invalidParams({ reason: 'invalid_action' }) })()
    const actionTitle = params.action === 'repair' ? '修复' : '高清'
    const created = await canvas.createImage(sessionId, { sourcePath: generated.source_path, replaceNodeId: params.replaceNodeId, replaceOccupied: true, title: params.resultTitle?.trim() || `${target.node.title ?? '图片'} · ${actionTitle}`, x: target.node.x + 24, y: target.node.y + 24, width: target.node.width, height: target.node.height })
    changed(sessionId, created)
    return { document: created.document, nodeIds: [created.node.id] }
  }

  const handlers: Record<string, (args: Record<string, unknown>, context: ToolContext) => Promise<unknown>> = {
    design_fonts: async () => { if (!options.fonts) throw new Error('capability_unavailable'); return options.fonts() },
    canvas_export_pptx: async args => { if (!options.exportPptx) throw new Error('capability_unavailable'); return options.exportPptx(text(args.sessionId, 'invalid_session_id'), args.reuseExisting === true, isDesktopLocale(args.language) ? args.language : undefined) },
    canvas_render_slide: async args => { if (!options.renderSlide) throw new Error('capability_unavailable'); return options.renderSlide(text(args.sessionId, 'invalid_session_id'), text(args.nodeId, 'invalid_canvas_node_id')) },
    design_catalog: async args => loadDesignCatalog(catalog, await options.mcpServers().catch(() => []), args as DesignCatalogRequest),
    design_catalog_detail: async args => loadDesignCatalogDetail(catalog, text(args.id, 'invalid_design_catalog_id')),
    design_state: async args => designState(await sessions.context(text(args.sessionId, 'invalid_session_id'))),
    design_style_decision: async args => {
      const sessionId = text(args.sessionId, 'invalid_session_id')
      const context = await sessions.context(sessionId)
      const current = designState(context)
      if (args.decision !== 'selected' && args.decision !== 'skipped') throw RequestError.invalidParams({ reason: 'invalid_decision' })
      if (args.decision === 'selected' && (args.styleRef === undefined || args.styleRef === null)) throw RequestError.invalidParams({ reason: 'style_ref_required' })
      const styleRef = args.decision === 'selected' ? resourceRef(args.styleRef, 'style') : null
      if (args.decision === 'selected' && !styleRef) throw RequestError.invalidParams({ reason: 'style_ref_required' })
      await persistDesignStyleDecision(context.cwd, current, args.decision, styleRef, resolveResource)
      options.resolveStyleChoice(sessionId)
      const design = designState(context)
      options.notify(DESIGN_STATE_CHANGED, { sessionId, design })
      return design
    },
    design_system_set: async args => {
      const sessionId = text(args.sessionId, 'invalid_session_id')
      const context = await sessions.context(sessionId)
      const current = designState(context)
      const designSystemRef = args.designSystemRef === undefined || args.designSystemRef === null ? null : resourceRef(args.designSystemRef, 'design-system')
      await persistDesignSystemSelection(context.cwd, current, designSystemRef, resolveResource)
      const design = designState(context)
      options.notify(DESIGN_STATE_CHANGED, { sessionId, design })
      return design
    },
    design_features: async () => ({ features: { imageProcessing: await imageProcessing.check() } }),
    canvas_upload_status: async (args, context) => canvasCommandContext.run({ operationId: '', sessionId: String(args.sessionId), observer: typeof context.headers['x-monkeyai-observer'] === 'string' ? context.headers['x-monkeyai-observer'] : undefined }, () => canvas.uploadStatus(text(args.sessionId, 'invalid_session_id'), text(args.uploadId, 'invalid_canvas_export_upload'))),
    canvas_get: async (args, context) => {
      const sessionId = text(args.sessionId, 'invalid_session_id')
      const result = await canvas.get(sessionId, context.headers['x-monkeyai-remote'] === '1')
      return { ...result, generationTasks: (await generations.list(sessionId, result.document, context.headers['x-monkeyai-remote'] === '1')).map(task => context.headers['x-monkeyai-remote'] === '1' ? { ...task, resumable: false } : task), activity: canvas.activity.snapshot(sessionId), features: { imageProcessing: imageProcessing.snapshot() } }
    },
    canvas_apply: async args => {
      const sessionId = text(args.sessionId, 'invalid_session_id')
      const operation = parseCanvasOperation(args.operation)
      const observed = args.expectedRevision
      if (observed !== undefined && (typeof observed !== 'number' || !Number.isSafeInteger(observed) || observed < 0)) throw RequestError.invalidParams({ reason: 'invalid_canvas_revision' })
      const nodeIds = operationNodeIds(operation)
      const result = await canvas.apply(sessionId, operation, document => {
        checkCanvasRevision(document.revision ?? 0, observed)
        canvas.activity.assertIdle(sessionId, relatedNodeIds(document, nodeIds))
        return operation
      })
      changed(sessionId, result)
      return { document: result.document }
    },
    canvas_duplicate: async args => {
      const sessionId = text(args.sessionId, 'invalid_session_id')
      const result = await canvas.duplicate(sessionId, args.nodeIds)
      changed(sessionId, result)
      return { document: result.document, nodeIds: result.nodes.map(node => node.id) }
    },
    canvas_select: async (args, context) => {
      const nodeIds = args.nodeIds as string[]
      return { selection: await canvas.setSelection(text(args.sessionId, 'invalid_session_id'), { nodeIds, ...(typeof args.focusedNodeId === 'string' && args.focusedNodeId ? { focusedNodeId: args.focusedNodeId } : {}) }, String(context.headers['x-monkeyai-observer'] ?? '')) }
    },
    // 界面直接把它们当附件交给 session/queue；canvasNodeId 让消息里的画布节点对上附件
    canvas_selected_sources: async args => (await canvas.selectedAttachmentSources(text(args.sessionId, 'invalid_session_id'), args.nodeIds as string[] | undefined)).map(source => ({ name: source.name, ...(canvasCommandContext.getStore()?.remote ? { path: source.relativePath } : { uri: pathToFileURL(source.path).href }), canvasNodeId: source.canvasNodeId })),
    canvas_import_image: async args => {
      const sessionId = text(args.sessionId, 'invalid_session_id')
      const result = await canvas.importImage(sessionId, { ...nodeScope(args), name: String(args.name ?? ''), dataUrl: String(args.dataUrl ?? ''), x: Number(args.x), y: Number(args.y), width: args.width === undefined ? undefined : Number(args.width), height: args.height === undefined ? undefined : Number(args.height) })
      changed(sessionId, result)
      return { document: result.document, nodeIds: [result.node.id] }
    },
    canvas_import_video: async args => {
      const sessionId = text(args.sessionId, 'invalid_session_id')
      const result = await canvas.importVideo(sessionId, { ...nodeScope(args), ...mediaImportSource(args), name: String(args.name ?? ''), x: Number(args.x), y: Number(args.y), width: Number(args.width), height: Number(args.height), durationMs: Number(args.durationMs) })
      changed(sessionId, result)
      return { document: result.document, nodeIds: [result.node.id] }
    },
    canvas_import_audio: async args => {
      const sessionId = text(args.sessionId, 'invalid_session_id')
      const result = await canvas.importAudio(sessionId, { ...nodeScope(args), ...mediaImportSource(args), name: String(args.name ?? ''), x: Number(args.x), y: Number(args.y), durationMs: Number(args.durationMs) })
      changed(sessionId, result)
      return { document: result.document, nodeIds: [result.node.id] }
    },
    canvas_import_extracted_media: async args => {
      const sessionId = text(args.sessionId, 'invalid_session_id')
      if (!record(args.video) || !record(args.audio)) throw RequestError.invalidParams({ reason: 'invalid_canvas_media_source' })
      const media = (value: Record<string, unknown>) => ({ uploadId: text(value.uploadId, 'invalid_canvas_export_upload'), name: text(value.name, 'invalid_canvas_media_source') })
      const result = await canvas.importExtractedMedia(sessionId, { ...nodeScope(args), video: media(args.video), audio: media(args.audio), x: Number(args.x), y: Number(args.y), width: Number(args.width), height: Number(args.height), durationMs: Number(args.durationMs) })
      changed(sessionId, result)
      return { document: result.document, nodeIds: result.nodeIds }
    },
    canvas_export_upload: async args => {
      const sessionId = text(args.sessionId, 'invalid_session_id')
      if (args.action === 'begin') {
        if (!['mp4', 'webm', 'wav', 'mp3', 'm4a', 'png', 'jpeg', 'webp', 'gif', 'svg'].includes(String(args.format)) || args.purpose !== undefined && args.purpose !== 'import') throw RequestError.invalidParams({ reason: 'invalid_canvas_export_upload' })
        return canvas.exportUpload(sessionId, { action: 'begin', format: args.format as import('@monkeyai/protocol').CanvasMediaUploadFormat, bytes: Number(args.bytes), ...(args.purpose === 'import' ? { purpose: 'import' } : {}) })
      }
      const uploadId = text(args.uploadId, 'invalid_canvas_export_upload')
      if (args.action === 'append') return canvas.exportUpload(sessionId, { action: 'append', uploadId, offset: Number(args.offset), data: text(args.data, 'invalid_canvas_export_upload') })
      if (args.action === 'cancel') return canvas.exportUpload(sessionId, { action: 'cancel', uploadId })
      throw RequestError.invalidParams({ reason: 'invalid_canvas_export_upload' })
    },
    canvas_import_project_source: async args => {
      if (args.kind !== 'video' && args.kind !== 'audio' && args.kind !== 'image') throw RequestError.invalidParams({ reason: 'invalid_canvas_media_clip' })
      if (args.sourcePath !== undefined && (args.dataUrl !== undefined || args.uploadId !== undefined)) throw RequestError.invalidParams({ reason: 'invalid_canvas_media_source' })
      const source = args.sourcePath !== undefined ? { sourcePath: text(args.sourcePath, 'invalid_canvas_media_source') } : { name: text(args.name, 'invalid_canvas_media_source'), ...mediaImportSource(args) }
      return canvas.importProjectSource(text(args.sessionId, 'invalid_session_id'), { nodeId: text(args.nodeId, 'invalid_canvas_node_id'), kind: args.kind, ...source })
    },
    canvas_append_media_project: async args => {
      const sessionId = text(args.sessionId, 'invalid_session_id')
      if (args.kind !== 'video' && args.kind !== 'audio') throw RequestError.invalidParams({ reason: 'invalid_canvas_media_clip' })
      const result = await canvas.appendMediaProject(sessionId, { nodeId: text(args.nodeId, 'invalid_canvas_node_id'), kind: args.kind, name: String(args.name ?? ''), ...mediaImportSource(args), durationMs: Number(args.durationMs) })
      changed(sessionId, result)
      return { document: result.document, nodeIds: [result.node.id], clip: result.clip }
    },
    canvas_append_video_images: async args => {
      const sessionId = text(args.sessionId, 'invalid_session_id')
      if (!Array.isArray(args.images)) throw RequestError.invalidParams({ reason: 'invalid_canvas_video_clip' })
      const result = await canvas.appendVideoImages(sessionId, { language: desktopLanguage(args.language), nodeId: text(args.nodeId, 'invalid_canvas_node_id'), images: args.images, durationMs: args.durationMs === undefined ? undefined : Number(args.durationMs) })
      changed(sessionId, result)
      return { document: result.document, nodeIds: [result.node.id] }
    },
    canvas_append_video_image: async args => {
      const sessionId = text(args.sessionId, 'invalid_session_id')
      const result = await canvas.appendVideoImage(sessionId, { language: desktopLanguage(args.language), nodeId: text(args.nodeId, 'invalid_canvas_node_id'), name: String(args.name ?? ''), dataUrl: String(args.dataUrl ?? ''), durationMs: args.durationMs === undefined ? undefined : Number(args.durationMs) })
      changed(sessionId, result)
      return { document: result.document, nodeIds: [result.node.id], clip: result.clip }
    },
    canvas_inspect_gif: async args => canvas.inspectGif(text(args.sessionId, 'invalid_session_id'), text(args.nodeId, 'invalid_canvas_node_id')),
    canvas_expand_gif_timeline: async args => {
      const sessionId = text(args.sessionId, 'invalid_session_id')
      const result = await canvas.expandGifTimeline(sessionId, { language: desktopLanguage(args.language), nodeId: text(args.nodeId, 'invalid_canvas_node_id'), startMs: args.startMs === undefined ? undefined : Number(args.startMs) })
      changed(sessionId, result)
      return { document: result.document, nodeIds: [result.node.id], frameCount: result.frameCount, originalFrameCount: result.originalFrameCount, durationMs: result.durationMs, sampled: result.sampled }
    },
    canvas_export_video_gif: async args => canvas.exportVideoGif(text(args.sessionId, 'invalid_session_id'), text(args.nodeId, 'invalid_canvas_node_id'), desktopLanguage(args.language)),
    canvas_create_image: async args => {
      const sessionId = text(args.sessionId, 'invalid_session_id')
      const result = await canvas.createBlankImage(sessionId, blankNodeInput(args))
      changed(sessionId, result)
      return { document: result.document, nodeIds: [result.node.id] }
    },
    canvas_create_video: async args => {
      const sessionId = text(args.sessionId, 'invalid_session_id')
      const result = await canvas.createBlankVideo(sessionId, blankNodeInput(args))
      changed(sessionId, result)
      return { document: result.document, nodeIds: [result.node.id] }
    },
    canvas_create_media_project: async args => {
      const sessionId = text(args.sessionId, 'invalid_session_id')
      if (args.projectKind !== 'video' && args.projectKind !== 'audio') throw RequestError.invalidParams({ reason: 'invalid_canvas_media_project' })
      const result = await canvas.createMediaProject(sessionId, { ...blankNodeInput(args), projectKind: args.projectKind, initialTrackName: typeof args.initialTrackName === 'string' && args.initialTrackName.trim() ? args.initialTrackName : undefined })
      changed(sessionId, result)
      return { document: result.document, nodeIds: [result.node.id] }
    },
    canvas_create_text: async args => {
      const sessionId = text(args.sessionId, 'invalid_session_id')
      const result = await canvas.createText(sessionId, { ...blankNodeInput(args), fontSize: args.fontSize === undefined ? undefined : Number(args.fontSize) })
      changed(sessionId, result)
      return { document: result.document, nodeIds: [result.node.id] }
    },
    canvas_create_html: async args => {
      const sessionId = text(args.sessionId, 'invalid_session_id')
      const input = blankNodeInput(args)
      const { x, y, width, height } = input
      const language = desktopLanguage(args.language)
      if (!Number.isFinite(x) || !Number.isFinite(y) || [width, height].some(value => value !== undefined && (!Number.isFinite(value) || value <= 0))) throw RequestError.invalidParams({ reason: 'invalid_canvas_html_position' })
      const result = await canvas.createHtml(sessionId, {
        ...input, title: input.title ?? 'HTML 容器', freeform: true, empty: true, draft: false, userInitiated: true,
        content: `<!doctype html><html lang="${language}" dir="${desktopLanguageDirection(language)}"><head><meta charset="UTF-8"><meta name="viewport" content="width=device-width,initial-scale=1"><style>*{box-sizing:border-box}html,body{width:100%;height:100%;margin:0;background:transparent}</style></head><body><!-- monkeyai-empty-container --></body></html>`,
      })
      changed(sessionId, result)
      return { document: result.document, nodeIds: [result.node.id] }
    },
    canvas_update_html: async args => {
      const sessionId = text(args.sessionId, 'invalid_session_id')
      if (typeof args.expectedContent !== 'string') throw RequestError.invalidParams({ reason: 'invalid_canvas_html_expected_content' })
      const result = await canvas.updateHtml(sessionId, text(args.nodeId, 'invalid_canvas_node_id'), args.content as string, args.expectedContent)
      changed(sessionId, result)
      return { document: result.document }
    },
    canvas_html_image_media: async (args, context) => {
      const sessionId = text(args.sessionId, 'invalid_session_id'), nodeId = text(args.nodeId, 'invalid_canvas_node_id')
      const assetPath = text(args.assetPath, 'invalid_asset_path')
      const sourcePath = await canvas.htmlImageTarget(sessionId, nodeId, assetPath)
      let generatedSource: string
      if (args.action === 'remove_background') {
        generatedSource = (await media.removeBackground(sessionId, { source_path: sourcePath })).source_path
      } else if (args.action === 'repair') {
        generatedSource = (await media.repair(sessionId, { source_path: sourcePath })).source_path
      } else if (args.action === 'upscale') {
        generatedSource = (await media.upscale(sessionId, { source_path: sourcePath, scale: 2 })).source_path
      } else throw RequestError.invalidParams({ reason: 'invalid_action' })
      const result = await canvas.replaceHtmlImage(sessionId, nodeId, assetPath, generatedSource)
      changed(sessionId, result)
      return { document: result.document }
    },
    canvas_media: mediaAction,
    canvas_production: async args => {
      if (!options.production) throw new Error('production_unavailable')
      if (!['create_storyboards', 'prepare_video_plan', 'create_project', 'set_duration', 'prepare_confirmation', 'answer_confirmation'].includes(String(args.action)) || args.action === 'prepare_confirmation' && !['duration', 'script_review'].includes(String(args.confirmation_kind))) throw new Error('invalid_production_action')
      return options.production.call(text(args.sessionId, 'invalid_session_id'), args, true)
    },
    canvas_generate_media: async (args, context) => {
      const sessionId = text(args.sessionId, 'invalid_session_id'), nodeId = text(args.nodeId, 'invalid_canvas_node_id')
      const { document } = await canvas.get(sessionId)
      const node = document.nodes.find(item => item.id === nodeId)
      if (!node || node.locked || node.type !== args.kind || (node.type !== 'image' && node.type !== 'video') || node.type === 'video' && node.clips?.length) throw RequestError.invalidParams({ reason: 'invalid_canvas_generation_target' })
      if (typeof args.prompt !== 'string' || node.type === 'image' && !args.prompt.trim()) throw RequestError.invalidParams({ reason: 'invalid_media_prompt' })
      const prompt = args.prompt
      if (!record(args.parameters)) throw RequestError.invalidParams({ reason: 'invalid_media_parameters' })
      if (node.type === 'image' && node.layerGroupId) throw RequestError.invalidParams({ reason: 'invalid_canvas_generation_target' })
      // 界面路径必须指定视频模型和模式，缺失时拒绝而不是悄悄使用默认模型。
      if (node.type === 'video') { text(args.model, 'invalid_media_video_model'); text(args.mode, 'invalid_media_generate_video') }
      // 图片可以指定模型，也可以不指定（省略即按会话选择回落）
      const imageModel = node.type === 'image' && args.model !== undefined ? text(args.model, 'invalid_media_model') : undefined
      const referenceNodeId = args.referenceNodeId === undefined ? undefined : text(args.referenceNodeId, 'invalid_canvas_image_source')
      if (referenceNodeId && node.type !== 'image') throw RequestError.invalidParams({ reason: 'invalid_canvas_image_source' })
      const input = { nodeId, prompt, kind: node.type, parameters: args.parameters, ...(referenceNodeId ? { referenceNodeId } : {}), ...(node.type === 'video' ? { model: args.model, mode: args.mode, references: args.references } : imageModel ? { model: imageModel } : {}) } as CanvasGenerationInput
      return generations.generate(sessionId, input, (status, elapsedMs) => { void context.progress(elapsedMs, undefined, status) }, args.retry === true)
    },
    canvas_resume_media: async (args, context) => generations.resume(text(args.sessionId, 'invalid_session_id'), text(args.nodeId, 'invalid_canvas_node_id'), (status, elapsedMs) => { void context.progress(elapsedMs, undefined, status) }),
    canvas_prepare_pptx: async args => canvas.preparePptxExport(text(args.sessionId, 'invalid_session_id')),
    design_resource_media: async args => {
      // 媒体地址有两种入口：按 ref + 相对 path 重新生成，或给服务端已生成的完整地址补 token。
      if (typeof args.url === 'string') {
        if (options.bundled && await options.bundled.isTrustedUrl(args.url)) return options.bundled.mediaUrl(args.url)
        return options.resources.mediaUrl(args.url, args.refresh === true)
      }
      const path = text(args.path, 'invalid_design_resource_path')
      if (path.split('/').some(part => !part || part === '.' || part === '..')) throw RequestError.invalidParams({ reason: 'invalid_design_resource_path' })
      const value = args.ref
      if (!record(value) || typeof value.kind !== 'string') throw RequestError.invalidParams({ reason: 'invalid_design_resource_ref' })
      const ref = resourceRef(value, value.kind as DesignResourceRef['kind'])
      if (!ref) throw RequestError.invalidParams({ reason: 'invalid_design_resource_ref' })
      const target = await resolveResource(ref)
      return target.client.media(target.source, ref, path, args.refresh === true)
    },
  }

  return async (name, args, context) => {
    const handler = handlers[name]
    if (!handler || !record(args)) return { content: [{ type: 'text', text: 'unknown_design_tool' }], isError: true }
    try {
      const sessionId = typeof args.sessionId === 'string' ? args.sessionId : ''
      const nodeIds = name === 'canvas_duplicate' && Array.isArray(args.nodeIds) ? args.nodeIds.filter((id): id is string => typeof id === 'string')
        : typeof args.nodeId === 'string' ? [args.nodeId, ...(typeof args.replaceNodeId === 'string' ? [args.replaceNodeId] : [])] : []
      if (name === 'canvas_duplicate') canvas.activity.assertIdle(sessionId, relatedNodeIds((await canvas.get(sessionId)).document, nodeIds))
      const generating = name === 'canvas_generate_media' || name === 'canvas_resume_media'
      if (name === 'canvas_generate_media' && canvas.activity.tasks(sessionId).some(task => nodeIds.includes(task.nodeId) && task.kind === 'generating')) throw new Error('canvas_generation_in_progress')
      const processing = ['canvas_media', 'canvas_html_image_media', 'canvas_append_media_project', 'canvas_append_video_image', 'canvas_append_video_images', 'canvas_update_html', 'canvas_expand_gif_timeline'].includes(name)
      if (name === 'canvas_resume_media' && canvas.activity.tasks(sessionId).some(task => nodeIds.includes(task.nodeId) && task.kind !== 'generating')) throw new Error('canvas_node_busy')
      const result = generating || processing
        ? await canvas.activity.run(sessionId, nodeIds, generating ? 'generating' : 'processing', () => handler(args, context), name !== 'canvas_resume_media')
        : await handler(args, context)
      return structuredResult(result)
    } catch (error) {
      const conflict = uncommittedRevisionConflict(error)
      if (conflict) return { ...structuredResult(conflict), isError: true }
      if (error instanceof ImageModelNotConfiguredError && error.submitted === false && canvasCommandContext.getStore()) {
        return { ...structuredResult({ reason: error.message, submitted: false }), isError: true }
      }
      const failure = imageCapabilityFailure(error)
      if (failure) return { ...structuredResult(failure), isError: true }
      return { content: [{ type: 'text', text: errorReason(error) }], isError: true }
    }
  }
}
