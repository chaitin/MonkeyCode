/**
 * [INPUT]: 依赖画布服务、会话工具上下文与 MCP 取消信号。
 * [OUTPUT]: 提供画布 MCP 工具；风格等待在首次读取前后检查取消，避免停止后重新悬挂。
 * [POS]: 设计能力面向引擎的画布工具入口。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
import { randomInt } from 'node:crypto'
import { agentResult, type ToolContext, type ToolHandler } from '@monkeyai/capability-kit'
import type { Tool } from '@modelcontextprotocol/sdk/types.js'
import type { CanvasCompositeMode, CanvasDocument, CanvasOperation, DesignTaskSelection, ImageCanvasNode, VideoGenerationParameters } from '@monkeyai/protocol'
import { HTML_ARTIFACT_SIZE_HINT } from '@monkeyai/protocol/html-artifact'
import { errorDetail } from '../errors.ts'
import { MAX_CANVAS_GROUP_MEMBERS } from '@monkeyai/protocol'
import { DesignCanvasService } from './service.ts'
import { parseCanvasOperation } from './store.ts'
import type { CanvasProductionService } from './production.ts'
import { loadDesignCatalogDetail, loadLogoCatalogPool, searchDesignCatalogTemplates, type DesignCatalogSource } from '../catalog/catalog.ts'

// 引擎用的画布工具（MCP 服务 monkeyai-canvas）。会话由请求头 X-MonkeyAI-Session-ID 给出；改动经 changed 推给界面。

type Changed = (sessionId: string, operation: CanvasOperation, document: CanvasDocument) => void
type Capture = (sessionId: string, nodeId: string, includeNodeIds?: string[], compositeMode?: CanvasCompositeMode) => Promise<{ document: CanvasDocument; operation: CanvasOperation; previewPath?: string; outputPath?: string; compositeNode?: ImageCanvasNode; failureReason?: string }>
type JuryChanged = (sessionId: string, result: Record<string, unknown>) => void

/** 画布服务以 ACP invalidParams 抛出的错误把原因码放在 data.reason，工具结果里给原因码而不是信封 */
export function errorReason(error: unknown): string {
  const reason = (error as { data?: { reason?: unknown } } | null)?.data?.reason
  if (reason === 'canvas_html_too_large') return `${reason}: ${HTML_ARTIFACT_SIZE_HINT}`
  return errorDetail(error)
}

function requireCatalog(source: DesignCatalogSource | undefined): DesignCatalogSource {
  if (!source) throw new Error('design_catalog_unavailable')
  return source
}

const record = (value: unknown): value is Record<string, unknown> => typeof value === 'object' && value !== null && !Array.isArray(value)
const optionalNumber = (value: unknown, fallback?: number) => value === undefined ? fallback : typeof value === 'number' && Number.isFinite(value) ? value : NaN
const optionalString = (value: unknown) => value === undefined ? undefined : typeof value === 'string' ? value : null
const optionalBoolean = (value: unknown) => value === undefined ? undefined : typeof value === 'boolean' ? value : null

const CREATE_HTML_DESCRIPTION = '在画布创建 HTML 节点并返回 Agent 可写的 artifact_path。仅在没有合适的已选 HTML 容器时调用；若用户消息引用了已选 HTML 容器，无论容器是否为空，都应先调用 canvas_get_selection，直接写入其 artifact_path 并用 canvas_commit_html 提交，禁止复制或新建旁置节点。写完 index.html 后必须调用 canvas_commit_html。网页原型中一个独立页面必须对应一个独立 HTML 节点：开始编写每页前先调用本工具，不得把多个页面或路由塞入同一 artifact；Host 会将页面自动横向平铺。跨页链接和按钮必须在 HTML 中使用真实的相对 artifact 路径（兄弟页面通常为 ../目标节点ID/index.html），确保网站脱离画布也能在普通浏览器中完整跳转；不要依赖预览层代替页面实现导航。本会话未预选演示文稿类型：当用户要的是幻灯片/PPT 时，每一页仍要用本工具单独建节点，并传入从 1 开始的 slide_index；一旦传入页码，画布就按页码横向排页，并允许按该页序导出 PPTX。海报必须有独立图片底图与透明真实文字层，不允许纯文字海报；文字覆盖层应设置 pass_through=true，让底图节点可直接拖动。' + HTML_ARTIFACT_SIZE_HINT
const PATCH_COMMON_PROPERTIES = {
  x: { type: 'number' }, y: { type: 'number' },
  width: { type: 'number', exclusiveMinimum: 0 }, height: { type: 'number', exclusiveMinimum: 0 },
  zIndex: { type: 'integer' }, title: { type: ['string', 'null'] },
  locked: { type: 'boolean' }, hidden: { type: 'boolean' },
  groupId: { type: ['string', 'null'], description: '所属的现有收纳组 ID；null 移回主画布，不支持嵌套分组。' },
}
const PATCH_TYPE_PROPERTIES: Record<string, Record<string, unknown>> = {
  image: {
    source: { type: 'string' }, preview: { type: ['string', 'null'] }, rotation: { type: 'number' },
    flipX: { type: 'boolean' }, flipY: { type: 'boolean' }, opacity: { type: 'number', minimum: 0, maximum: 1 },
    crop: { type: ['object', 'null'] }, mask: { type: ['array', 'null'], items: { type: 'object' } },
    layerGroupId: { type: ['string', 'null'] }, layerKind: { enum: ['background', 'object', 'text', 'effect', null] },
    compositeKey: { type: 'string' }, compositeError: { type: ['string', 'null'] },
  },
  html: {
    entry: { type: 'string' }, empty: { type: ['boolean', 'null'] }, draft: { type: 'boolean' },
    preview: { type: ['string', 'null'] }, passThrough: { type: 'boolean' },
  },
  video: {
    source: { type: 'string' }, empty: { type: ['boolean', 'null'] },
    durationMs: { type: ['number', 'null'], exclusiveMinimum: 0 },
    trimStartMs: { type: ['number', 'null'], minimum: 0 }, trimEndMs: { type: ['number', 'null'], exclusiveMinimum: 0 },
    parameters: { type: ['object', 'null'] }, versions: { type: 'array', items: { type: 'object' } },
    watermark: { type: ['object', 'null'] }, colorGrading: { type: ['object', 'null'] },
    subtitles: { type: ['array', 'null'], items: { type: 'object' }, maxItems: 50 },
    clips: { type: 'array', items: { type: 'object' } }, loopCount: { type: ['integer', 'null'], minimum: 0, maximum: 65535 },
  },
  audio: {
    source: { type: 'string' }, durationMs: { type: 'number', exclusiveMinimum: 0 },
    trimStartMs: { type: ['number', 'null'], minimum: 0 }, trimEndMs: { type: ['number', 'null'], exclusiveMinimum: 0 },
  },
  text: {
    content: { type: 'string', maxLength: 20000, description: '文本正文；Markdown 使用 contentFormat=markdown。' },
    contentFormat: { enum: ['plain', 'markdown', null] },
    textRole: { enum: ['note', 'outline', 'script', 'storyboard', 'assets', null] },
    sourceNodeId: { type: ['string', 'null'] }, sourceContent: { type: ['string', 'null'], maxLength: 20000 },
    fontFamily: { type: 'string', minLength: 1, maxLength: 100 }, fontSize: { type: 'number', exclusiveMinimum: 0, maximum: 500 },
    fontWeight: { type: 'integer', minimum: 100, maximum: 900 }, color: { type: 'string', pattern: '^#[0-9a-fA-F]{6}$' },
    textAlign: { enum: ['left', 'center', 'right'] }, lineHeight: { type: 'number', minimum: 0.5, maximum: 5 },
    letterSpacing: { type: 'number', minimum: -20, maximum: 100 },
    backgroundColor: { type: ['string', 'null'], pattern: '^#[0-9a-fA-F]{6}$' }, opacity: { type: 'number', minimum: 0, maximum: 1 },
  },
  group: {},
  'media-project': {
    projectKind: { enum: ['video', 'audio'] }, durationMs: { type: 'number', minimum: 0 },
    tracks: { type: 'array', items: { type: 'object' } },
  },
}
const NODE_PATCH_SCHEMA = {
  description: '必须包含与目标节点一致的 type，另外至少一个可更新字段；只传改动字段，不要传完整节点或嵌套 style。',
  oneOf: Object.entries(PATCH_TYPE_PROPERTIES).map(([type, properties]) => ({
    type: 'object', properties: { type: { const: type }, ...PATCH_COMMON_PROPERTIES, ...properties },
    required: ['type'], minProperties: 2, additionalProperties: false,
  })),
}

const CREATE_SLIDE_DESCRIPTION = 'PPTX 的每一页都必须传 slide_index，从 1 开始，与最终 .pptx 页序一致，封面是 1。edit-existing-deck 继承源稿风格时传 style_source=inherited；Host 仅在 DESIGN.md 与 EDIT_PLAN.json 都已存在时接受。'

const textRoles = ['note', 'outline', 'script', 'storyboard', 'assets'] as const
const placementNodeSchema = { type: 'string', description: '本次触发生成的真实文稿节点ID。新容器在该文稿附近自动避让排布，不修改该文稿；以分镜为参照的新图片/视频放在分镜组外的主画布，不继承分镜组，随后按稳定片段ID归组。不要传图片/视频锚点，不与 anchor_node_id 混用。' }

const productionReferenceSchema = { type: 'object', properties: { nodeId: { type: 'string' }, jobId: { type: 'string' }, tailOfJobId: { type: 'string', description: '前一视频经用户确认的实际剪辑尾帧；先建立视频依赖，生成前才解析真实图片，禁止用计划尾帧冒充。' }, primary: { const: true, description: '仅多图参考模式：恰好一个reference_image声明为主要起始帧。' }, role: { enum: ['first_frame', 'last_frame', 'reference_image', 'reference_audio', 'reference_video'] }, start_seconds: { type: 'number', minimum: 0 }, require_audio: { type: 'boolean' } }, oneOf: [{ required: ['nodeId'], not: { anyOf: [{ required: ['jobId'] }, { required: ['tailOfJobId'] }] } }, { required: ['jobId'], not: { anyOf: [{ required: ['nodeId'] }, { required: ['tailOfJobId'] }] } }, { required: ['tailOfJobId'], not: { anyOf: [{ required: ['nodeId'] }, { required: ['jobId'] }] } }], additionalProperties: false }
const productionTimingSchema = { type: 'object', properties: { events: { type: 'array', minItems: 1, maxItems: 100, items: { type: 'object', properties: { kind: { enum: ['dialogue', 'action', 'pause', 'reaction'] }, startMs: { type: 'integer', minimum: 0 }, endMs: { type: 'integer', minimum: 1 }, description: { type: 'string', minLength: 1, maxLength: 2000 }, basis: { type: 'string', minLength: 1, maxLength: 2000 } }, required: ['kind', 'startMs', 'endMs', 'description', 'basis'], additionalProperties: false } } }, required: ['events'], additionalProperties: false }
const continuityStateSchema = { type: 'object', minProperties: 1, maxProperties: 20, propertyNames: { minLength: 1, maxLength: 80 }, additionalProperties: { type: 'string', minLength: 1, maxLength: 200 }, description: '实体ID→可见事实；起终记录相同实体。同场连续边界后镜startState逐项等于前镜endState；机位另写prompt，不混入状态。未出现/离场也明确记录。' }
const productionContinuitySchema = { type: 'object', properties: { sceneId: { type: 'string', pattern: '^[a-zA-Z0-9][a-zA-Z0-9_-]{0,127}$', description: '稳定场景ID，如kitchen；换机位不换场景ID。' }, previousVideoJobId: { type: 'string', pattern: '^[a-zA-Z0-9][a-zA-Z0-9_-]{0,127}$' }, boundary: { enum: ['opening', 'action', 'eyeline', 'cut', 'ellipsis', 'scene_change'] }, startState: continuityStateSchema, endState: continuityStateSchema, transitionIn: { type: 'string', minLength: 1, maxLength: 300 }, transitionOut: { type: 'string', minLength: 1, maxLength: 300 } }, required: ['sceneId', 'boundary', 'startState', 'endState', 'transitionIn', 'transitionOut'], additionalProperties: false }
const productionJobSchema = {
  type: 'object', required: ['id', 'kind', 'title', 'dependsOn'], additionalProperties: false,
  properties: {
    id: { type: 'string' }, kind: { enum: ['script', 'assets', 'storyboard', 'plan', 'image', 'video'] }, title: { type: 'string', maxLength: 200 },
    dependsOn: { type: 'array', maxItems: 500, items: { type: 'string' } }, retry_rejected: { const: true, description: '仅用户已拒绝的完成视频可重新登记；保留原节点、原请求与任务记录，新节点与费用须重新批准。' }, imageRole: { enum: ['character', 'scene', 'keyframe', 'other'], description: '图片用途；角色图必须经用户看图确认。未分类旧图也需确认，不得错标绕过。' }, durationMs: { type: 'number', exclusiveMinimum: 0 }, order: { type: 'integer', minimum: 1, maximum: 200 },
    members: { type: 'array', maxItems: 200, items: { type: 'object', properties: { shotId: { type: 'string' }, sourceStartMs: { type: 'number', minimum: 0 }, sourceEndMs: { type: 'number', exclusiveMinimum: 0 } }, required: ['shotId', 'sourceStartMs', 'sourceEndMs'], additionalProperties: false } },
    continuity: productionContinuitySchema,
    media: { oneOf: [
      { type: 'object', properties: { kind: { const: 'image' }, prompt: { type: 'string', minLength: 1, maxLength: 20000 }, model: { type: 'string', description: '可省略；Host优先保留当前任务模型，新任务自动绑定会话已选图片模型，不需查找ID。' }, reference: productionReferenceSchema, parameters: { type: 'object', description: '缺省字段由Host沿用当前任务参数或所选图片模型默认值，count默认1；显式字段保留。', properties: { aspect_ratio: { type: 'string' }, quality: { enum: ['1K', '2K', '4K'] }, count: { const: 1 } }, additionalProperties: false } }, required: ['kind', 'prompt'], additionalProperties: false },
      { type: 'object', properties: { kind: { const: 'video' }, prompt: { type: 'string', maxLength: 2000 }, model: { type: 'string', description: '可省略；Host优先保留当前任务模型，新任务沿用用户已确认的production.videoSettings.modelId。' }, mode: { enum: ['text_to_video', 'image_to_video', 'last_frame_to_video', 'first_last_to_video', 'reference_image_to_video'], description: '可省略；Host沿用本段startChoice、当前任务或已确认整片策略。显式模式仍须符合用户确认。' }, references: { type: 'array', maxItems: 30, items: productionReferenceSchema }, parameters: { type: 'object', description: '比例、分辨率和声音缺省时由Host沿用当前任务或已确认视频设置；生成时长仍须明确声明。', properties: { aspect_ratio: { type: 'string' }, resolution: { type: 'string' }, duration_seconds: { type: 'integer', minimum: 4, maximum: 15 }, generate_audio: { type: 'boolean' }, seed: { type: 'integer', minimum: 0 } }, required: ['duration_seconds'], additionalProperties: false } }, required: ['kind', 'prompt', 'references', 'parameters'], additionalProperties: false },
    ] },
  },
}

const revisionFrameSchema = { type: 'object', properties: { kind: { enum: ['original', 'current_start', 'previous_tail', 'next_start', 'image', 'new_image', 'none'] }, nodeId: { type: 'string' }, prompt: { type: 'string', minLength: 1, maxLength: 20000 } }, required: ['kind'], additionalProperties: false }
const productionRevisionSchema = { type: 'object', properties: { targetJobId: { type: 'string' }, continueFromJobId: { type: 'string', description: '不传则仅替换目标段；传入则同时重做从该视频job开始的后续，保留中间未选段。' }, instructions: { type: 'string', minLength: 1, maxLength: 2000 }, first: revisionFrameSchema, last: revisionFrameSchema, durationSeconds: { type: 'integer', minimum: 4, maximum: 15 }, settings: { type: 'object', properties: { modelId: { type: 'string' }, mode: { enum: ['text_to_video', 'image_to_video', 'first_last_to_video', 'reference_image_to_video'] }, aspectRatio: { type: 'string' }, resolution: { type: 'string' }, generateAudio: { type: 'boolean' }, endFrameControl: { const: true, type: 'boolean' } }, additionalProperties: false } }, required: ['instructions', 'first', 'last'], additionalProperties: false }

export const CANVAS_TOOLS: Tool[] = [
  { name: 'canvas_get_document', description: '读取当前设计会话的画布文档和全部节点。', inputSchema: { type: 'object', properties: {}, additionalProperties: false } },
  { name: 'canvas_production', description: '独立创作操作，无剧本→分镜→成片全局阶段。保存文稿不创建任务。create_storyboards(root_id来源文稿,operation_id,expected_source_content)创建独立分镜方案，返回新root_id；同一文稿可有多个方案。想法/方案来源先自动write独立script，script_review经真实用户采用后自动创作assets和逐镜storyboard分镜组；普通分镜生成不自动创建视频制作方案；用户点击分镜组“生成视频制作方案”后prepare_video_plan(root_id,group_id,expected_revision)，按read.recovery.video_plan与next_action在同一来源操作write方案，保存即停止，不创建视频操作、媒体任务或授权；已有textRole=script的完整稿复用为输入，不强制重写。source只冻结原始输入，不能因此跳过剧本创作；内部步骤不是全局阶段。分镜及片段组不提供旧视频制作按钮；用户后续可自由使用方案或分镜，生成图片/视频直接调用通用媒体工具，不依赖旧视频操作，不新增费用确认阶段。create_project(root_id排布参照,node_ids已有视频,project_id)独立装配明确选择的已验收视频，可跨操作、只用部分，node_ids顺序即工程顺序；工程不等于导出MP4。创建请求重试必须复用同一operation_id/project_id，不能重复创建。已有操作read，以execution、next_action与recovery为事实；来源变化只列state.sourceUpdates，展示快照与当前差异，不覆盖下游或撤销原请求。已有视频输入不自动更新，保留旧方案、素材、历史与工程。以下逐段授权、验收和停止规则仅用于恢复已有视频操作，不约束新的通用媒体请求。按内容、时长及真实模型能力组合相邻镜头为片段，不固定每段镜数，不默认一镜一视频；members保留分镜真实区间。保留已有片段状态，默认只改明确选择的片段；无关片段和整片封口不阻塞本段。prepare_revision签发首尾来源、配置和范围确认，原样AskUserQuestion等待真实回答；修订确认不是生成授权。模式、参考角色、数量、参数严格服从模型能力，不猜时长或静默换配置。plan登记分镜清单或补本段及必要图片，每次必须同时传jobs数组和sealed布尔值（登记中false，清单完整true；不代表授权生成），已提交请求与成功产物冻结；write带expected_source_content，改正文带expected_content，变更带最新expected_revision。Host绑定已选模型和公布默认值，按真实缺口补配置，不读本地文件猜模型。授权绑定不可变输入、参数与范围；仅run_job_ids可新生成。已有请求run/resume_version只恢复原任务，unknown不等于失败，用户继续时最多查询一次，不sleep、新POST、换模型重试或重复计费。保留已有视频真实验收记录；图片需要真实验收；image_review可仅采用暂停，或采用并生成明确展示的本段视频。Agent不得代调select_segment/answer_confirmation/approve/set_duration。视频落盘即停，不自动下段或装配。保留分组真实成员关系，视觉收纳不能改动已提交业务输入。required_arguments仅提示需补字段，不是工具参数。', inputSchema: { type: 'object', properties: { root_id: { type: 'string' }, group_id: { type: 'string', description: '仅prepare_video_plan：明确点击的分镜组ID，Host按真实成员校验归属、正文与复核。' }, action: { enum: ['create_storyboards', 'prepare_video_plan', 'create_project', 'read', 'recommend_duration', 'prepare_confirmation', 'prepare_revision', 'resume_version', 'plan', 'repair_video_strategy', 'write', 'review_timing', 'run', 'fail'] }, expected_revision: { type: 'integer', minimum: 0 }, operation_id: { type: 'string' }, project_id: { type: 'string' }, node_ids: { type: 'array', minItems: 1, maxItems: 200, uniqueItems: true, items: { type: 'string' } }, title: { type: 'string', maxLength: 200 }, confirmation_kind: { enum: ['duration', 'script_review', 'video_settings', 'segment_start', 'image_review', 'payment'] }, revision_plan: productionRevisionSchema, node_id: { type: 'string', description: '仅resume_version：read.recovery.video_revision.archived_tasks中的原版本node_id。' }, video_mode: { enum: ['text_to_video', 'image_to_video', 'last_frame_to_video', 'first_last_to_video', 'reference_image_to_video'] }, job_id: { type: 'string' }, jobs: { type: 'array', maxItems: 500, items: productionJobSchema, description: 'action=plan必填，且必须同时传sealed；仅改sealed或remove_job_ids时传[]。' }, remove_job_ids: { type: 'array', maxItems: 500, uniqueItems: true, items: { type: 'string' }, description: '仅plan：分镜阶段允许删改合并后通过remove_job_ids原子移除分镜任务及对应分镜文本节点，自动清理镜头依赖并重排order；先确认用户内容取舍，不删除媒体和视频快照。视频阶段仅移除未提交、无成功产物且不再被任何任务依赖/引用的图片任务，供修订普通续拍清单时清理多余计划尾帧。保留原画布节点与文件，不删除成功素材或已接单记录。' }, sealed: { type: 'boolean', description: 'action=plan必填：false表示清单仍在登记；true表示清单完整并校验。与jobs同时传入；不表示正文已完成、不冻结后续分镜编辑，也不授权媒体生成。' }, recommended_duration_ms: { type: 'integer', minimum: 1, maximum: 86400000 }, timing: productionTimingSchema, expected_content: { type: 'string', maxLength: 20000 }, passed: { type: 'boolean' }, notes: { type: 'string', minLength: 1, maxLength: 2000 }, content: { type: 'string', maxLength: 20000 }, expected_source_content: { type: 'string', maxLength: 20000 }, error: { type: 'string', maxLength: 2000 } }, required: ['root_id', 'action'], additionalProperties: false } },
  { name: 'canvas_get_selection', description: '读取用户当前选择的节点标识和节点内容；选中收纳组时同时返回组内成员，groupId 表示所属组，分组并未合并正文；精修任务必须先调用。选中的 HTML 节点会额外返回可直接写入的 artifact_path；用户要求往该容器放置或修改网页内容时，无论容器是否为空都复用此节点并提交，不要复制或再创建 HTML 节点。首次填充空网页或演示文稿容器时，本工具会先等待用户选择或跳过设计风格。', inputSchema: { type: 'object', properties: {}, additionalProperties: false } },
  { name: 'design_await_style_choice', description: '等待用户选择或跳过设计风格；选择完成后在同一轮继续。', inputSchema: { type: 'object', properties: {}, additionalProperties: false } },
  { name: 'canvas_create_html', description: CREATE_HTML_DESCRIPTION + CREATE_SLIDE_DESCRIPTION, inputSchema: { type: 'object', properties: { title: { type: 'string' }, x: { type: 'number' }, y: { type: 'number' }, width: { type: 'number', exclusiveMinimum: 0 }, height: { type: 'number', exclusiveMinimum: 0 }, pass_through: { type: 'boolean' }, slide_index: { type: 'integer', minimum: 1, description: '演示文稿页序，从 1 开始且唯一。传入后画布按页码横向排页，该画布即可按此页序导出 PPTX；普通网页原型与海报请省略。' }, style_source: { type: 'string', enum: ['inherited'], description: '仅用于 edit-existing-deck，表示页面继承源 PPTX 的已验证 DESIGN.md。' } }, additionalProperties: false } },
  { name: 'canvas_create_text', description: '创建可编辑的备忘、剧本或分镜文本节点。已有选中文本时用 canvas_update_node 原位修改，不新建副本。content 使用 Markdown；新建分镜等下游文稿时传 source_node_id，自动沿用来源文本的尺寸和字号并记录正文快照，避免固定小卡片在缩放后不可读；传 text_role=storyboard 可在同一次创建中原子保存本镜正文、角色与来源，按镜增量写回，不先写整份工作稿。传 source_node_id 时应省略 x/y，由 Host 在来源右侧按固定三列网格排列；placement_node_id 可指定当前视觉设定等触发文稿，来源关联仍由 source_node_id 决定。', inputSchema: { type: 'object', properties: { title: { type: 'string' }, content: { type: 'string', maxLength: 20000 }, text_role: { type: 'string', enum: [...textRoles], description: '本次创建的文稿角色，默认 note。分镜传 storyboard，与正文和来源一起原子保存。' }, source_node_id: { type: 'string', description: '来源文本节点 ID。未显式指定的宽高及文字样式继承来源，并记录 sourceNodeId/sourceContent。' }, placement_node_id: placementNodeSchema, x: { type: 'number' }, y: { type: 'number' }, width: { type: 'number', exclusiveMinimum: 0 }, height: { type: 'number', exclusiveMinimum: 0 } }, anyOf: [{ required: ['source_node_id'] }, { required: ['x', 'y'] }], additionalProperties: false } },
  { name: 'canvas_add_artifact_asset', description: '把工作区内已有图片安全复制到指定 HTML Artifact，并返回可直接写入 HTML/CSS 的相对路径。', inputSchema: { type: 'object', properties: { node_id: { type: 'string' }, source_path: { type: 'string' } }, required: ['node_id', 'source_path'], additionalProperties: false } },
  { name: 'canvas_commit_html', description: '验证 HTML 节点的 index.html 并提交到画布。' + HTML_ARTIFACT_SIZE_HINT, inputSchema: { type: 'object', properties: { node_id: { type: 'string' }, allow_duplicate: { type: 'boolean', description: '仅当用户明确要求完全重复页面时设为 true。' } }, required: ['node_id'], additionalProperties: false } },
  { name: 'canvas_prepare_pptx', description: '依据当前设计画布中按 slide_index 排序的 HTML 页面生成可编辑 PPTX 导出清单，返回 manifest_path 和页数；画布上没有页序页面时拒绝。', inputSchema: { type: 'object', properties: {}, additionalProperties: false } },
  { name: 'canvas_capture_preview', description: '使用真实隔离 Renderer 截取节点。网页原型和 PPTX 只传 node_id。include_node_ids 只用于海报分层合成，会创建标题为「合成海报」的独立图片节点；prototype 与 slide_deck 会话传入 include_node_ids 会被拒绝。layout_mode=current 保留当前坐标、旋转、翻转、裁剪和透明度；layout_mode=align 以图片容器为基准自动精确重叠。同一组参数失败后最多重试一次；再次失败应报告错误并停止，不得连续盲目重试。', inputSchema: { type: 'object', properties: { node_id: { type: 'string' }, include_node_ids: { type: 'array', maxItems: 31, items: { type: 'string' } }, layout_mode: { type: 'string', enum: ['current', 'align'] } }, required: ['node_id'], additionalProperties: false } },
  {
    name: 'design_jury_submit',
    description: '提交一轮五视角结构化评审。每次新建或精修任务以 round=1 开启新的评审周期，同一周期内 round 连续递增且每轮只能成功提交一次；参数错误时修正后重试原 round，不得跳轮。Host 确定性计算分数、must-fix 阻塞和通过状态。',
    inputSchema: {
      type: 'object',
      properties: {
        node_id: { type: 'string', description: '已通过 canvas_capture_preview 生成真实预览的目标 node.id。' },
        round: { type: 'integer', minimum: 1, maximum: 3, description: '当前评审周期的连续成功评审编号；新任务从 1 开始，失败调用不增加 round。' },
        reviews: {
          type: 'array', minItems: 5, maxItems: 5,
          items: {
            type: 'object',
            properties: {
              role: { type: 'string', enum: ['designer', 'critic', 'brand', 'accessibility', 'copy'], description: '必须使用小写枚举值，五份 review 各使用一次。' },
              score: { type: 'number', minimum: 0, maximum: 10 },
              summary: { type: 'string' },
              findings: {
                type: 'array',
                items: { type: 'object', properties: { severity: { type: 'string', enum: ['must_fix', 'should_fix', 'nice_to_have'], description: 'must-fix 使用 severity=must_fix 表示，不要在 review 上添加独立 must_fix 字段。' }, message: { type: 'string' }, evidence: { type: 'string' } }, required: ['severity', 'message', 'evidence'], additionalProperties: false },
              },
            },
            required: ['role', 'score', 'summary', 'findings'],
            additionalProperties: false,
          },
        },
      },
      required: ['node_id', 'round', 'reviews'],
      additionalProperties: false,
    },
  },
  { name: 'canvas_create_image', description: '把工作区内已有图片写入画布；本工具不生成图片且不接受 prompt。需要生图时先调用 media_generate_image，再把 source_path 原样传入。若用户消息引用了一个已选图片容器，必须传其节点 ID 为 anchor_node_id：空容器会被原位填充；非空容器会被保留，并在其右侧留出间距创建沿用展示长边、按实际图片比例的新容器，方便对照结果；空容器的1:1只是占位，不能强制裁切或拉伸成片。不得自行删除原容器或把结果叠在原图上。', inputSchema: { type: 'object', properties: { source_path: { type: 'string', description: '工作区内已有图片路径，通常来自 media_generate_image 的 source_path。' }, anchor_node_id: { type: 'string', description: '作为放置参照的已选图片容器节点 ID；空容器原位填充，非空容器保留且结果自动放到其右侧。' }, placement_node_id: placementNodeSchema, title: { type: 'string' }, x: { type: 'number' }, y: { type: 'number' }, width: { type: 'number', exclusiveMinimum: 0 }, height: { type: 'number', exclusiveMinimum: 0 } }, required: ['source_path'], additionalProperties: false } },
  { name: 'canvas_create_video', description: '把 media_generate_video 返回的本地视频写入画布。传 anchor_node_id 时原位填充或替换该视频容器，旧内容自动进入历史版本；未提供的生成参数继承原视频。width 和 height 只在未指定比例时用来对齐容器；generation_parameters.aspect_ratio 才决定容器比例，选 1:1 容器就必须是 1:1。', inputSchema: { type: 'object', properties: { source_path: { type: 'string' }, anchor_node_id: { type: 'string' }, placement_node_id: placementNodeSchema, title: { type: 'string' }, x: { type: 'number' }, y: { type: 'number' }, width: { type: 'number', exclusiveMinimum: 0, description: '成片像素宽度。替换容器时只用来对齐比例，不会把容器放大到像素尺寸。' }, height: { type: 'number', exclusiveMinimum: 0, description: '成片像素高度。替换容器时只用来对齐比例，不会把容器放大到像素尺寸。' }, duration_ms: { type: 'number', exclusiveMinimum: 0 }, generation_parameters: { type: 'object', properties: { model: { type: 'string' }, aspect_ratio: { type: 'string' }, resolution: { type: 'string' }, duration_seconds: { type: 'number', exclusiveMinimum: 0 }, generate_audio: { type: 'boolean' }, seed: { type: 'integer' }, fps: { type: 'number', exclusiveMinimum: 0 } }, additionalProperties: false } }, required: ['source_path', 'duration_ms'], additionalProperties: false } },
  {
    name: 'canvas_compose_media_project',
    description: '按已确认顺序和素材区间，把当前画布里的真实分镜图、视频及音频组装为一个新的可编辑视频工程。只传真实节点ID，不传路径。图片必须给 duration_ms；音视频默认沿用节点裁剪区间，可显式给 source_start_ms/source_end_ms。画面与声音分别按输入顺序追加；start_ms 可指定落点，同轨不能重叠。expected_duration_ms 校验整片预算。保留全部源节点，不自动加速、循环、配乐、转场或修补缺镜，不修改已有工程。容器尚未烘焙的调色、水印、字幕或图片变换需先导出。结果是可播放工程，不是已导出MP4，也不代表连续性质量通过；静帧工程只能称动态分镜预览。',
    inputSchema: { type: 'object', properties: {
      title: { type: 'string', minLength: 1, maxLength: 200 }, placement_node_id: placementNodeSchema,
      clips: { type: 'array', minItems: 1, maxItems: 200, items: { type: 'object', properties: {
        node_id: { type: 'string' }, title: { type: 'string', maxLength: 200 }, start_ms: { type: 'number', minimum: 0 }, duration_ms: { type: 'number', exclusiveMinimum: 0 }, source_start_ms: { type: 'number', minimum: 0 }, source_end_ms: { type: 'number', exclusiveMinimum: 0 },
      }, required: ['node_id'], additionalProperties: false } },
      expected_duration_ms: { type: 'number', exclusiveMinimum: 0 }, x: { type: 'number' }, y: { type: 'number' }, width: { type: 'number', exclusiveMinimum: 0 }, height: { type: 'number', exclusiveMinimum: 0 },
    }, required: ['title', 'clips'], additionalProperties: false },
  },
  { name: 'canvas_create_layer_group', description: '把 media_extract_layers 的成功结果原子导入为对齐的图片图层组。传 anchor_node_id 时，空图片容器原位填充；非空图片容器保留，新图层组自动放到其右侧并保持内部对齐。只有隔离的画布分层任务可传 replace_anchor=true，将预建副本原位替换为图层组。', inputSchema: { type: 'object', properties: { layers: { type: 'array', minItems: 1, maxItems: 32, items: { type: 'object', properties: { source_path: { type: 'string' }, title: { type: 'string' }, kind: { type: 'string', enum: ['background', 'object', 'text', 'effect'] } }, required: ['source_path', 'title'], additionalProperties: false } }, anchor_node_id: { type: 'string', description: '作为新图层组放置参照的图片容器节点 ID。' }, replace_anchor: { type: 'boolean', description: '仅隔离分层任务使用：原位替换预建副本，避免额外保留一份副本。' }, x: { type: 'number' }, y: { type: 'number' }, width: { type: 'number', exclusiveMinimum: 0 }, height: { type: 'number', exclusiveMinimum: 0 } }, required: ['layers'], additionalProperties: false } },
  {
    name: 'canvas_group_story_assets',
    description: '将本次成功生成或明确复用的分镜、角色图、场景图、分镜图或视频片段，按来源剧本自动收入独立收纳组。source_node_id 必须是当前画布真实来源文本ID，node_ids 只传本批真实节点ID；storyboards 必须是该来源的 storyboard 文本，clips 允许同来源的分镜文本、空白占位或已填充的图片与视频混合，占位容器创建时即入组，不等生成完成；入组不改变 empty 标记或制作状态。用同一个稳定 segment_id 将本段首帧、计划尾帧、实际剪辑尾帧与视频放在同组，segment_title 是展示名称（如片段 01），不得按图片/视频类型拆开；其余类别必须是已填充图片。Host 按来源ID、类别及片段ID复用分组，不按相似标题猜测；支持追加、重试、重命名后复用。片段生成后可将对应的多个分镜文本从同来源系统分镜组收入片段组；已有手动分组或其他片段组的素材保留原归属并在 preserved_node_ids 返回，不强制挪组。必须检查 grouping_complete=true、group_on_main_canvas=true 才能宣称全部归组成功；false 时按返回的真实归属处理，不能把调用成功当作归组完成。不合并或复制素材，不改原文、文件或尺寸；分镜和片段组的新成员自动避让网格排列，已有成员坐标不变。仅clips可用空node_ids预建当前片段组，其他类别不建空组；不支持嵌套。缺节点、跨来源分镜、锁定、忙碌或容量超限整体失败。生成流程中自动调用，无需让用户手动分组。',
    inputSchema: { type: 'object', properties: {
      source_node_id: { type: 'string' }, placement_node_id: placementNodeSchema, kind: { enum: ['storyboards', 'characters', 'scenes', 'keyframes', 'clips'] },
      segment_id: { type: 'string', minLength: 1, maxLength: 128, pattern: '^[a-zA-Z0-9][a-zA-Z0-9_-]*$', description: 'kind=clips 时必填：同段稳定身份，原生制作用视频 job ID；独立制作用首次视频节点 ID，重做仍沿用。其他类别不传。' },
      segment_title: { type: 'string', minLength: 1, maxLength: 100, description: 'kind=clips 的片段展示名；不作为匹配依据，重命名后仍复用原组。' },
      node_ids: { type: 'array', minItems: 0, maxItems: MAX_CANVAS_GROUP_MEMBERS, uniqueItems: true, items: { type: 'string' }, description: '真实成员ID；仅clips允许空列表预建片段组。' },
    }, required: ['source_node_id', 'kind', 'node_ids'], additionalProperties: false },
  },
  {
    name: 'canvas_update_node',
    description: '通过 Canvas Operation 移动、缩放、更新或重排节点；参数必须放在 operation 内。node.update 的 patch.type 必须与目标节点类型一致，例如更新分镜：{"operation":{"type":"node.update","nodeId":"目标ID","patch":{"type":"text","content":"正文","textRole":"storyboard"}}}。文字样式直接放在 patch 内；文本节点不传 style、id 或 versions。参数校验失败后先按错误修正再继续，不得用相同错误结构批量重试。仅合成预览时不要调用本工具。',
    inputSchema: {
      type: 'object',
      properties: {
        operation: {
          oneOf: [
            { type: 'object', properties: { type: { const: 'node.move' }, nodeId: { type: 'string' }, x: { type: 'number' }, y: { type: 'number' } }, required: ['type', 'nodeId', 'x', 'y'], additionalProperties: false },
            { type: 'object', properties: { type: { const: 'node.resize' }, nodeId: { type: 'string' }, width: { type: 'number', exclusiveMinimum: 0 }, height: { type: 'number', exclusiveMinimum: 0 } }, required: ['type', 'nodeId', 'width', 'height'], additionalProperties: false },
            { type: 'object', properties: { type: { const: 'node.reorder' }, nodeId: { type: 'string' }, zIndex: { type: 'number' } }, required: ['type', 'nodeId', 'zIndex'], additionalProperties: false },
            { type: 'object', properties: { type: { const: 'node.update' }, nodeId: { type: 'string' }, patch: NODE_PATCH_SCHEMA }, required: ['type', 'nodeId', 'patch'], additionalProperties: false },
          ],
        },
      },
      required: ['operation'],
      additionalProperties: false,
    },
  },
  { name: 'canvas_delete_node', description: '仅当用户明确要求删除时，从画布删除一个未锁定节点；不得为了替换、编辑或腾出位置而删除容器。', inputSchema: { type: 'object', properties: { node_id: { type: 'string' } }, required: ['node_id'], additionalProperties: false } },
  { name: 'design_catalog_search', description: '搜索与首页相同的 OhMyInspire 公开图片模版目录（Logo 搜索 query=logo）；返回简要列表和模版 ID，完整提示词须再调用 design_catalog_detail。', inputSchema: { type: 'object', properties: { query: { type: 'string', maxLength: 100, description: '搜索词，默认 logo。' }, page: { type: 'integer', minimum: 1, maximum: 100, description: '分页页码，默认 1，每页 20 项。' } }, additionalProperties: false } },
  { name: 'design_catalog_detail', description: '读取目录资源详情。本地内置设计风格 ID 直接返回本地详情，不访问远端；design_catalog_search 返回的模版 ID 则读取公开目录详情，包括完整 examplePrompt 和可用预览图。', inputSchema: { type: 'object', properties: { id: { type: 'string', minLength: 1, maxLength: 200 } }, required: ['id'], additionalProperties: false } },
  { name: 'design_catalog_logo_batch', description: '从 OhMyInspire 的 Logo 二级分类免费池随机取得四个本设计会话未使用的模版及完整提示词，把效果图安全保存到本工作区并返回可用 Read 读取的 previewSourcePath（无图或获取失败则明确 previewStatus）；无需语义搜索。换批再次调用并传入此前使用过的 exclude_ids，以便会话重连后仍不重复。少于四个时返回 exhausted=true，改走六方向 fallback。', inputSchema: { type: 'object', properties: { exclude_ids: { type: 'array', maxItems: 100, items: { type: 'string', maxLength: 200 } } }, additionalProperties: false } },
]

/** 工具名保持稳定以兼容预加载；参数与说明按会话复制，不能污染其他设计任务。 */
export function canvasToolsForDesignType(designType?: DesignTaskSelection['designType']): Tool[] {
  return CANVAS_TOOLS.map(tool => {
    const scoped = structuredClone(tool)
    if (scoped.name === 'canvas_create_html' && designType !== 'slide_deck' && designType !== undefined) {
      // 通用工作区保留完整 PPT 能力，包括编辑现有 PPT 时继承风格。
      delete scoped.inputSchema.properties!.style_source
      scoped.description = CREATE_HTML_DESCRIPTION
    }
    return scoped
  })
}

export class CanvasTools {
  private readonly service: DesignCanvasService
  private readonly production?: CanvasProductionService
  private readonly session: (headers: Record<string, unknown>) => string
  private readonly changed: Changed
  private readonly capture: Capture
  private readonly juryChanged: JuryChanged
  private readonly catalog?: DesignCatalogSource
  private readonly usedLogoTemplates = new Map<string, Set<string>>()
  private readonly logoBatchPending = new Map<string, Promise<void>>()
  private readonly styleChoiceWaiters = new Map<string, Set<() => void>>()

  constructor(options: { production?: CanvasProductionService; service: DesignCanvasService; session(headers: Record<string, unknown>): string; changed: Changed; capture: Capture; juryChanged: JuryChanged; catalog?: DesignCatalogSource }) {
    this.service = options.service
    this.production = options.production
    this.session = options.session
    this.changed = options.changed
    this.capture = options.capture
    this.juryChanged = options.juryChanged
    this.catalog = options.catalog
  }

  readonly handle: ToolHandler = async (name, args, context) => {
    const sessionId = this.session(context.headers)
    try {
      const operation = record(args.operation) ? args.operation : undefined
      const nodeIds = [args.node_id, args.anchor_node_id, operation?.nodeId, ...(Array.isArray(args.include_node_ids) ? args.include_node_ids : [])].filter((id): id is string => typeof id === 'string')
      const mutating = ['canvas_add_artifact_asset', 'canvas_commit_html', 'canvas_create_image', 'canvas_create_video', 'canvas_create_layer_group', 'canvas_delete_node', 'canvas_capture_preview'].includes(name)
      // 分层子任务写回时可复用外层任务的目标；按任务计数，不能提前释放外层保护。
      const result = mutating ? await this.service.activity.run(sessionId, nodeIds, 'processing', () => this.call(sessionId, name, args, context), false) : await this.call(sessionId, name, args, context)
      return agentResult(result)
    } catch (error) {
      let reason = errorReason(error)
      if (name === 'canvas_update_node' && reason === 'invalid_canvas_node_patch') {
        const patch = record(args.operation) && record(args.operation.patch) ? args.operation.patch : undefined
        const properties = patch && typeof patch.type === 'string' ? PATCH_TYPE_PROPERTIES[patch.type] : undefined
        const knownType = patch && typeof patch.type === 'string' && Object.hasOwn(PATCH_TYPE_PROPERTIES, patch.type)
        const invalidKeys = knownType ? Object.keys(patch).filter(key => key !== 'type' && !Object.hasOwn(PATCH_COMMON_PROPERTIES, key) && !Object.hasOwn(properties!, key)) : []
        const detail = !knownType ? 'patch.type 必填，且必须与目标节点类型一致（image/html/video/audio/text/media-project/group）。'
          : invalidKeys.length ? `patch 含不允许的字段：${invalidKeys.join(', ')}。只传该节点类型支持的改动字段；文字样式直接放在 patch 内。`
            : 'patch 除 type 外至少需要一个可更新字段。'
        reason += `: ${detail} 更新分镜示例：{"operation":{"type":"node.update","nodeId":"目标ID","patch":{"type":"text","content":"正文","textRole":"storyboard"}}}。先修正参数再继续，不要重复提交同样的无效结构。`
      }
      return { content: [{ type: 'text', text: reason }], isError: true }
    }
  }

  /** 会话删除：忘掉它用过的 Logo 模板 */
  forget(sessionId: string): void {
    this.usedLogoTemplates.delete(sessionId)
    this.resolveStyleChoice(sessionId)
  }

  resolveStyleChoice(sessionId: string): void {
    for (const resolve of this.styleChoiceWaiters.get(sessionId) ?? []) resolve()
    this.styleChoiceWaiters.delete(sessionId)
  }

  private async awaitStyleChoice(sessionId: string, signal: AbortSignal): Promise<Record<string, unknown>> {
    if (signal.aborted) throw new Error('style_choice_wait_cancelled')
    const current = await this.service.styleChoice(sessionId)
    // 读取期间可能已经取消；AbortSignal 不会向后来注册的监听器重放 abort。
    if (signal.aborted) throw new Error('style_choice_wait_cancelled')
    if (current.decision || current.styleRef) return current
    await new Promise<void>((resolve, reject) => {
      const remove = () => {
        const waiters = this.styleChoiceWaiters.get(sessionId)
        waiters?.delete(done)
        if (waiters?.size === 0) this.styleChoiceWaiters.delete(sessionId)
      }
      const done = () => { remove(); signal.removeEventListener('abort', aborted); resolve() }
      const aborted = () => { remove(); reject(new Error('style_choice_wait_cancelled')) }
      let waiters = this.styleChoiceWaiters.get(sessionId)
      if (!waiters) this.styleChoiceWaiters.set(sessionId, waiters = new Set())
      waiters.add(done)
      signal.addEventListener('abort', aborted, { once: true })
      // 选择可能恰好发生在首次读取与 waiter 注册之间；注册后补读一次避免永远悬挂。
      void this.service.styleChoice(sessionId).then(latest => { if (latest.decision || latest.styleRef) done() }).catch(error => { remove(); signal.removeEventListener('abort', aborted); reject(error) })
    })
    return this.service.styleChoice(sessionId)
  }

  private async logoBatch(sessionId: string, excludeIds: string[] = []): Promise<Record<string, unknown>> {
    const previous = this.logoBatchPending.get(sessionId) ?? Promise.resolve()
    let release!: () => void
    const pending = new Promise<void>(resolve => { release = resolve })
    this.logoBatchPending.set(sessionId, pending)
    await previous
    try {
      const used = this.usedLogoTemplates.get(sessionId) ?? new Set<string>()
      const excluded = new Set([...used, ...excludeIds])
      const pool = await loadLogoCatalogPool(requireCatalog(this.catalog))
      const seen = new Set<string>()
      const available = pool.filter(item => {
        const id = item.ref.id
        if (seen.has(id)) return false
        seen.add(id)
        return !excluded.has(id)
      })
      if (available.length < 4) return { templates: [], total: pool.length, remaining: available.length, exhausted: true }
      for (let i = available.length - 1; i > 0; i--) {
        const j = randomInt(i + 1)
        const swap = available[i]!
        available[i] = available[j]!
        available[j] = swap
      }
      const templates = []
      for (const candidate of available) {
        try {
          const detail = await loadDesignCatalogDetail(requireCatalog(this.catalog), candidate.ref.id)
          if (detail.examplePrompt?.trim()) {
            let previewSourcePath: string | undefined
            let previewStatus = detail.previewUrl ? 'unavailable' : 'none'
            if (detail.previewUrl) {
              try {
                previewSourcePath = await this.service.saveCatalogPreview(sessionId, detail.previewUrl)
                previewStatus = 'available'
              } catch { /* keep the prompt; do not claim to have seen the reference image */ }
            }
            templates.push({ ...candidate, ...detail, previewSourcePath, previewStatus })
          }
        } catch { /* try another candidate from this category */ }
        if (templates.length === 4) break
      }
      if (templates.length < 4) throw new Error('logo_catalog_insufficient_details')
      for (const template of templates) used.add(template.ref.id)
      this.usedLogoTemplates.set(sessionId, used)
      return { templates, total: pool.length, remaining: available.length - 4, exhausted: false }
    } finally {
      release()
      if (this.logoBatchPending.get(sessionId) === pending) this.logoBatchPending.delete(sessionId)
    }
  }

  private async call(sessionId: string, name: string, args: Record<string, unknown>, context?: ToolContext): Promise<Record<string, unknown>> {
    if (name === 'canvas_production') {
      if (!this.production) throw new Error('production_unavailable')
      return this.production.call(sessionId, args, false, (status, elapsedMs) => { void context?.progress(elapsedMs, undefined, status) })
    }
    if (name === 'canvas_update_node' && record(args.operation) && record(args.operation.patch) && 'production' in args.operation.patch) throw new Error('production_use_dedicated_tool')
    if (name === 'design_await_style_choice') {
      if (!context) throw new Error('style_choice_wait_unavailable')
      return this.awaitStyleChoice(sessionId, context.signal)
    }
    if (name === 'design_catalog_logo_batch') {
      if (args.exclude_ids !== undefined && (!Array.isArray(args.exclude_ids) || args.exclude_ids.length > 100 || args.exclude_ids.some(id => typeof id !== 'string' || id.length > 200))) throw new Error('invalid_design_catalog_exclude_ids')
      return this.logoBatch(sessionId, args.exclude_ids as string[] | undefined)
    }
    if (name === 'design_catalog_search') {
      if (args.query !== undefined && (typeof args.query !== 'string' || args.query.length > 100)) throw new Error('invalid_design_catalog_query')
      if (args.page !== undefined && (typeof args.page !== 'number' || !Number.isInteger(args.page) || args.page < 1 || args.page > 100)) throw new Error('invalid_design_catalog_page')
      const templates = await searchDesignCatalogTemplates(requireCatalog(this.catalog), args.query as string ?? 'logo', args.page as number ?? 1)
      return { templates }
    }
    if (name === 'design_catalog_detail') {
      if (typeof args.id !== 'string' || !args.id.trim() || args.id.length > 200) throw new Error('invalid_design_catalog_id')
      if (/^catalog-[a-f0-9]{12}$/i.test(args.id.trim())) throw new Error('invalid_design_catalog_template_id: expected templateRef.id, received a resource version')
      return { template: await loadDesignCatalogDetail(requireCatalog(this.catalog), args.id as string) }
    }
    if (name === 'canvas_get_document') {
      const result = await this.service.get(sessionId)
      return { document: result.document }
    }
    if (name === 'canvas_get_selection') {
      const result = await this.service.getSelection(sessionId)
      if (result.nodes.some(node => node.type === 'html' && node.empty)) {
        const choice = await this.service.styleChoice(sessionId)
        if ((choice.designType === undefined || choice.designType === 'prototype' || choice.designType === 'slide_deck') && !choice.inheritedStyle && !choice.decision && !choice.styleRef) {
          if (!context) throw new Error('style_choice_wait_unavailable')
          await this.awaitStyleChoice(sessionId, context.signal)
        }
      }
      return { selection: result.selection, nodes: result.nodes }
    }
    if (name === 'canvas_create_html') {
      const title = optionalString(args.title), x = optionalNumber(args.x), y = optionalNumber(args.y), width = optionalNumber(args.width), height = optionalNumber(args.height), passThrough = optionalBoolean(args.pass_through)
      const slideIndex = args.slide_index, styleSource = args.style_source
      if (title === null || passThrough === null || [x, y, width, height].some(value => Number.isNaN(value)) || (slideIndex !== undefined && (typeof slideIndex !== 'number' || !Number.isSafeInteger(slideIndex) || slideIndex < 1)) || (styleSource !== undefined && styleSource !== 'inherited')) throw new Error('invalid_canvas_create_html')
      const result = await this.service.createHtml(sessionId, { title, x, y, width, height, passThrough, slideIndex, styleSource })
      this.changed(sessionId, result.operation, result.document)
      return { node: result.node, artifact_path: result.artifactPath, document: result.document }
    }
    if (name === 'canvas_group_story_assets') {
      const result = await this.service.groupStoryAssets(sessionId, args as unknown as import('./story-groups.ts').StoryGroupInput)
      if (result.operation) this.changed(sessionId, result.operation, result.document)
      return { ...result, ...(!result.grouping_complete ? { guidance: '尚未全部收入目标组，不得宣称归组完成。检查 preserved_node_ids 与 document 中的真实 groupId；主画布上的片段组自身必须无 groupId，素材必须属于该片段组。保留用户已有分组，不擅自强制挪组。' } : {}) }
    }
    if (name === 'canvas_create_text') {
      const title = optionalString(args.title), content = optionalString(args.content), sourceNodeId = optionalString(args.source_node_id), placementNodeId = optionalString(args.placement_node_id)
      const role = optionalString(args.text_role), textRole = textRoles.find(value => value === role)
      const x = optionalNumber(args.x), y = optionalNumber(args.y), width = optionalNumber(args.width), height = optionalNumber(args.height)
      if (title === null || content === null || sourceNodeId === null || placementNodeId === null || role !== undefined && textRole === undefined || [x, y, width, height].some(value => Number.isNaN(value))) throw new Error('invalid_canvas_create_text')
      const result = await this.service.createText(sessionId, { title, content, textRole, sourceNodeId, placementNodeId, x, y, width, height, contentFormat: 'markdown' })
      this.changed(sessionId, result.operation, result.document)
      return { node: result.node, document: result.document }
    }
    if (name === 'canvas_add_artifact_asset') {
      if (typeof args.node_id !== 'string' || typeof args.source_path !== 'string') throw new Error('invalid_canvas_artifact_asset')
      const result = await this.service.addHtmlArtifactAsset(sessionId, args.node_id, args.source_path)
      return { node_id: args.node_id, relative_path: result.relativePath }
    }
    if (name === 'canvas_capture_preview') {
      if (typeof args.node_id !== 'string' || (args.include_node_ids !== undefined && (!Array.isArray(args.include_node_ids) || args.include_node_ids.some(id => typeof id !== 'string')))) throw new Error('invalid_canvas_node_id')
      if (args.layout_mode !== undefined && args.layout_mode !== 'current' && args.layout_mode !== 'align') throw new Error('invalid_canvas_composite_mode')
      const result = await this.capture(sessionId, args.node_id, args.include_node_ids as string[] | undefined, args.layout_mode as CanvasCompositeMode | undefined)
      this.changed(sessionId, result.operation, result.document)
      if (result.failureReason) throw new Error(result.failureReason)
      return { node_id: args.node_id, preview_path: result.previewPath, ...(result.outputPath ? { output_path: result.outputPath } : {}), ...(result.compositeNode ? { composite_node: result.compositeNode } : {}), document: result.document }
    }
    if (name === 'design_jury_submit') {
      if (typeof args.node_id !== 'string' || typeof args.round !== 'number') throw new Error('invalid_design_jury_reviews')
      const result = await this.service.submitJury(sessionId, { nodeId: args.node_id, round: args.round, reviews: args.reviews })
      this.juryChanged(sessionId, result)
      return result
    }
    if (name === 'canvas_create_image') {
      const sourcePath = args.source_path, title = optionalString(args.title), x = optionalNumber(args.x), y = optionalNumber(args.y), width = optionalNumber(args.width), height = optionalNumber(args.height)
      if (typeof sourcePath !== 'string' || title === null || (args.anchor_node_id !== undefined && typeof args.anchor_node_id !== 'string') || [x, y, width, height].some(value => Number.isNaN(value))) throw new Error('invalid_canvas_create_image')
      const replaceNodeId = args.anchor_node_id as string | undefined
      const placementNodeId = optionalString(args.placement_node_id)
      if (placementNodeId === null) throw new Error('invalid_canvas_create_image')
      const result = await this.service.createImage(sessionId, { sourcePath, replaceNodeId, placementNodeId, placeBeside: true, title, x, y, width, height })
      this.changed(sessionId, result.operation, result.document)
      return { node: result.node, document: result.document }
    }
    if (name === 'canvas_create_video') {
      const sourcePath = args.source_path, title = optionalString(args.title), x = optionalNumber(args.x), y = optionalNumber(args.y), width = optionalNumber(args.width), height = optionalNumber(args.height), durationMs = optionalNumber(args.duration_ms)
      if (typeof sourcePath !== 'string' || title === null || durationMs === undefined || Number.isNaN(durationMs) || durationMs <= 0 || (args.anchor_node_id !== undefined && typeof args.anchor_node_id !== 'string') || [x, y, width, height].some(value => Number.isNaN(value))) throw new Error('invalid_canvas_create_video')
      let parameters: VideoGenerationParameters | undefined
      if (args.generation_parameters !== undefined) {
        if (!record(args.generation_parameters) || Object.keys(args.generation_parameters).some(key => !['model', 'aspect_ratio', 'resolution', 'duration_seconds', 'generate_audio', 'seed', 'fps'].includes(key))) throw new Error('invalid_canvas_video_parameters')
        const raw = args.generation_parameters
        if (raw.generate_audio !== undefined && typeof raw.generate_audio !== 'boolean') throw new Error('invalid_canvas_video_parameters')
        if (raw.seed !== undefined && !Number.isSafeInteger(raw.seed)) throw new Error('invalid_canvas_video_parameters')
        if ([raw.model, raw.aspect_ratio, raw.resolution].some(value => value !== undefined && typeof value !== 'string') || [raw.duration_seconds, raw.fps].some(value => value !== undefined && (typeof value !== 'number' || !Number.isFinite(value) || value <= 0))) throw new Error('invalid_canvas_video_parameters')
        parameters = { ...(typeof raw.model === 'string' ? { model: raw.model } : {}), ...(typeof raw.aspect_ratio === 'string' ? { aspectRatio: raw.aspect_ratio } : {}), ...(typeof raw.resolution === 'string' ? { resolution: raw.resolution } : {}), ...(typeof raw.duration_seconds === 'number' ? { durationSeconds: raw.duration_seconds } : {}), ...(typeof raw.fps === 'number' ? { fps: raw.fps } : {}), ...(typeof raw.generate_audio === 'boolean' ? { generateAudio: raw.generate_audio } : {}), ...(typeof raw.seed === 'number' ? { seed: raw.seed } : {}) }
      }
      const placementNodeId = optionalString(args.placement_node_id)
      if (placementNodeId === null) throw new Error('invalid_canvas_create_video')
      const result = await this.service.createVideo(sessionId, { sourcePath, replaceNodeId: args.anchor_node_id as string | undefined, placementNodeId, title, x, y, width, height, durationMs, parameters })
      this.changed(sessionId, result.operation, result.document)
      return { node: result.node, document: result.document }
    }
    if (name === 'canvas_compose_media_project') {
      const result = await this.service.composeMediaProject(sessionId, args as unknown as import('./composition.ts').CompositionInput)
      this.changed(sessionId, result.operation, result.document)
      return { node: result.node, document: result.document, quality_verdict: result.quality_verdict }
    }
    if (name === 'canvas_create_layer_group') {
      if (!Array.isArray(args.layers)) throw new Error('invalid_canvas_layer_group')
      const layers = args.layers.map(layer => {
        if (!record(layer) || typeof layer.source_path !== 'string' || typeof layer.title !== 'string' || (layer.kind !== undefined && !['background', 'object', 'text', 'effect'].includes(String(layer.kind)))) throw new Error('invalid_canvas_layer_group')
        return { sourcePath: layer.source_path, title: layer.title, ...(layer.kind ? { kind: layer.kind as 'background' | 'object' | 'text' | 'effect' } : {}) }
      })
      const x = optionalNumber(args.x), y = optionalNumber(args.y), width = optionalNumber(args.width), height = optionalNumber(args.height)
      if ((args.anchor_node_id !== undefined && typeof args.anchor_node_id !== 'string') || (args.replace_anchor !== undefined && typeof args.replace_anchor !== 'boolean')) throw new Error('invalid_canvas_layer_group')
      const replaceNodeId = args.anchor_node_id as string | undefined
      if ([x, y, width, height].some(value => Number.isNaN(value))) throw new Error('invalid_canvas_layer_group')
      const replaceOccupied = args.replace_anchor === true
      const result = await this.service.createLayerGroup(sessionId, { layers, x, y, width, height, replaceNodeId, placeBeside: !replaceOccupied, replaceOccupied })
      this.changed(sessionId, result.operation, result.document)
      return { group_id: result.groupId, nodes: result.nodes, document: result.document }
    }
    if (name === 'canvas_prepare_pptx') {
      const result = await this.service.preparePptx(sessionId)
      return { manifest_path: result.manifestPath, slide_count: result.slideCount }
    }
    if (name === 'canvas_commit_html') {
      if (typeof args.node_id !== 'string' || (args.allow_duplicate !== undefined && typeof args.allow_duplicate !== 'boolean')) throw new Error('invalid_canvas_node_id')
      const result = await this.service.commitHtml(sessionId, args.node_id, args.allow_duplicate === true)
      this.changed(sessionId, result.operation, result.document)
      return { node_id: args.node_id, document: result.document }
    }
    if (name === 'canvas_update_node') {
      if (!record(args.operation) || args.operation.type === 'node.create' || args.operation.type === 'node.delete' || args.operation.type === 'node.batch') throw new Error('invalid_canvas_operation')
      if (typeof args.operation.nodeId !== 'string') throw new Error('invalid_canvas_operation')
      const nodeId = args.operation.nodeId
      const operation = parseCanvasOperation(args.operation)
      // 同步落盘前校验真实占用，不给本次更新加一层会被自己误判的 processing 锁。
      const result = await this.service.apply(sessionId, operation, () => {
        this.service.activity.assertIdle(sessionId, [nodeId])
        return operation
      })
      this.changed(sessionId, result.operation, result.document)
      return { document: result.document }
    }
    if (name === 'canvas_delete_node') {
      if (typeof args.node_id !== 'string') throw new Error('invalid_canvas_node_id')
      const result = await this.service.apply(sessionId, { type: 'node.delete', nodeId: args.node_id })
      this.changed(sessionId, result.operation, result.document)
      return { document: result.document }
    }
    throw new Error('unknown_canvas_tool')
  }
}
