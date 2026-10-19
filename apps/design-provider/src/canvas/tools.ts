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
import { loadDesignCatalogDetail, loadLogoCatalogPool, searchDesignCatalogTemplates, type CatalogGet } from '../catalog/catalog.ts'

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

const record = (value: unknown): value is Record<string, unknown> => typeof value === 'object' && value !== null && !Array.isArray(value)
const optionalNumber = (value: unknown, fallback?: number) => value === undefined ? fallback : typeof value === 'number' && Number.isFinite(value) ? value : NaN
const optionalString = (value: unknown) => value === undefined ? undefined : typeof value === 'string' ? value : null
const optionalBoolean = (value: unknown) => value === undefined ? undefined : typeof value === 'boolean' ? value : null

const CREATE_HTML_DESCRIPTION = '在画布创建 HTML 节点并返回 Agent 可写的 artifact_path。仅在没有合适的已选 HTML 容器时调用；若用户消息引用了已选 HTML 容器，无论容器是否为空，都应先调用 canvas_get_selection，直接写入其 artifact_path 并用 canvas_commit_html 提交，禁止复制或新建旁置节点。写完 index.html 后必须调用 canvas_commit_html。网页原型中一个独立页面必须对应一个独立 HTML 节点：开始编写每页前先调用本工具，不得把多个页面或路由塞入同一 artifact；Host 会将页面自动横向平铺。跨页链接和按钮必须在 HTML 中使用真实的相对 artifact 路径（兄弟页面通常为 ../目标节点ID/index.html），确保网站脱离画布也能在普通浏览器中完整跳转；不要依赖预览层代替页面实现导航。海报文字覆盖层应设置 pass_through=true，让底图节点可直接拖动。' + HTML_ARTIFACT_SIZE_HINT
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
    id: { type: 'string' }, kind: { enum: ['script', 'assets', 'storyboard', 'plan', 'image', 'video', 'project'] }, title: { type: 'string', maxLength: 200 },
    dependsOn: { type: 'array', maxItems: 500, items: { type: 'string' } }, retry_rejected: { const: true, description: '仅用户已拒绝的完成视频可重新登记；保留原节点、原请求与任务记录，新节点与费用须重新批准。' }, imageRole: { enum: ['character', 'scene', 'keyframe', 'other'], description: '图片用途；角色图必须经用户看图确认。未分类旧图也需确认，不得错标绕过。' }, durationMs: { type: 'number', exclusiveMinimum: 0 }, order: { type: 'integer', minimum: 1, maximum: 200 },
    members: { type: 'array', maxItems: 200, items: { type: 'object', properties: { shotId: { type: 'string' }, sourceStartMs: { type: 'number', minimum: 0 }, sourceEndMs: { type: 'number', exclusiveMinimum: 0 } }, required: ['shotId', 'sourceStartMs', 'sourceEndMs'], additionalProperties: false } },
    continuity: productionContinuitySchema,
    media: { oneOf: [
      { type: 'object', properties: { kind: { const: 'image' }, prompt: { type: 'string', minLength: 1, maxLength: 20000 }, model: { type: 'string', description: '可省略；Host优先保留当前任务模型，新任务自动绑定会话已选图片模型，不需查找ID。' }, reference: productionReferenceSchema, parameters: { type: 'object', description: '缺省字段由Host沿用当前任务参数或所选图片模型默认值，count默认1；显式字段保留。', properties: { aspect_ratio: { type: 'string' }, quality: { enum: ['1K', '2K', '4K'] }, count: { const: 1 } }, additionalProperties: false } }, required: ['kind', 'prompt'], additionalProperties: false },
      { type: 'object', properties: { kind: { const: 'video' }, prompt: { type: 'string', maxLength: 2000 }, model: { type: 'string', description: '可省略；Host优先保留当前任务模型，新任务沿用用户已确认的production.videoSettings.modelId。' }, mode: { enum: ['text_to_video', 'image_to_video', 'last_frame_to_video', 'first_last_to_video', 'reference_image_to_video'], description: '可省略；Host沿用本段startChoice、当前任务或已确认整片策略。显式模式仍须符合用户确认。' }, references: { type: 'array', maxItems: 30, items: productionReferenceSchema }, parameters: { type: 'object', description: '比例、分辨率和声音缺省时由Host沿用当前任务或已确认视频设置；生成时长仍须明确声明。', properties: { aspect_ratio: { type: 'string' }, resolution: { type: 'string' }, duration_seconds: { type: 'integer', minimum: 4, maximum: 15 }, generate_audio: { type: 'boolean' }, seed: { type: 'integer', minimum: 0 } }, required: ['duration_seconds'], additionalProperties: false } }, required: ['kind', 'prompt', 'references', 'parameters'], additionalProperties: false },
    ] },
  },
}

export const CANVAS_TOOLS: Tool[] = [
  { name: 'canvas_get_document', description: '读取当前设计会话的画布文档和全部节点。', inputSchema: { type: 'object', properties: {}, additionalProperties: false } },
  { name: 'canvas_production', description: '每段准备图片/视频前必须按read.next_action签发prepare_confirmation(segment_start)，由用户选择推荐方式、新首帧、已验收前段实际尾帧或模型支持且剧情允许的无首帧视频。选择只对本段有效，不替代生成授权/结果验收；暂不决定就暂停，用户明确恢复或改选时重开此确认。已确认方式保存在视频startChoice，Agent不可伪写；缺新首帧请求时按read的plan动作补齐，不能因清单已封口拒绝修图；保留原图，新建修改版并改绑未提交视频，变更项重新授权。默认逐段续拍而非整片批量铺图：先生成并确认第一段首帧，再用首帧和本段脚本生成视频；验收后截实际剪辑尾帧作下一段首帧，随请求传前段交出状态与本段后续剧情，禁止重演已完成动作/对白或跳步。视频模式按实际能力优先image_to_video，只传first_frame；不支持时用reference_image_to_video，首帧reference_image声明primary=true，其他图仅辅助。不要为普通续拍登记额外计划尾帧生图任务；仅用户/已确认镜头明确要求精确结束画面，或模型仅支持首尾帧模式且已说明并确认时才用first_last_to_video准备计划尾帧，生成后仍截真实尾帧，不能冒充实际结果。每段run后必须read并prepare_confirmation(video_review)，原生问答自动复用本地截帧并播放实际视频，确认才落盘并放行下一段。tailOfJobId符号引用前段已确认的实际剪辑尾帧，不偷换已批准请求；动作连镜必须以tailOfJobId直接续首帧或从真实尾帧派生新机位首帧，不得用仅继承前段首帧的计划图冒充实际动作进度；切机位时新keyframe图片的reference用tailOfJobId派生，换场不强接。拒绝或暂缓暂停，不自动重拍；plan(retry_rejected=true)保留原片与原任务，新生成需确认生成内容。剧本→分镜→成片的持久制作记录。点击生成分镜后可信界面已initialize(stop_after=storyboard)，Agent initialize不传目标并复用记录，建立原生Task Plan，同一轮完成剧本与分镜。production.stopAfter=storyboard时分镜全部保存及复核后停止；read.recovery.storyboard_complete是完成标志，不能签发advance问答、进入成片或生成媒体。等待用户点击分镜分组上的生成视频按钮，由可信界面采用当前分镜并advance到film后继续原有视频流程。旧未设置stopAfter的制作沿用原确认流程。时长、稿件、视频比例/分辨率/声音、角色图和生成内容通过prepare_confirmation签发问题，再原样调用AskUserQuestion等待真实回答；界面先落盘再返回，随后read继续。Agent不能自调answer_confirmation/set_duration/advance/approve冒充用户同意；拒绝或跳过就暂停依赖，不重复逼问。next_action可能是AskUserQuestion。视频请求沿用production.videoSettings的modelId/aspectRatio/resolution/generateAudio，mode以当前段可信确认的startChoice.mode为准，未选时用整片默认mode；Agent传video_mode不能代替用户选择首尾帧策略，存在单首帧能力时Host默认选续拍，精确终点例外通过原生“生成策略”问题明确确认。旧首尾帧设置/清单按read.next_action调用repair_video_strategy(expected_revision)由Host原子恢复，不让Agent自行抄写或猜补整个清单；连续动作必须改为前段真实尾帧tailOfJobId，绝不能用前段首帧同源引用替代。Host保留已有project装配任务/镜头成员/已接单请求，缺装配元数据自动补齐；无产物且无引用的未提交尾帧任务退役，其确定绑定且未锁定/未忙碌/无其他制作引用的空占位可清理；真实图片、无可靠归属节点及资源文件均保留。失败计划修订若目标仍为空，占位nodeId不变并原位写回，旧终态请求先归档；原目标有真实内容才保留旧图另建，不改未知/可恢复任务。剩余缺口在recovery.plan_repair.issues逐项给出field/jobId/missing_ids，不再根据笼统“计划不完整”反复试封口；禁止直接重复旧生成问答；plan的remove_job_ids只能移除未提交、无产物且已无人引用的多余图片任务，保留画布节点与文件。不支持则重新确认，禁止静默替换。imageRole声明图片用途；角色图生成后先实际看图检查肢体、关节、左右、比例和身份，再prepare_confirmation(image_review)让用户看真实图确认；未确认禁止下游，修图保留原图且新生成另行授权。plan保留model/mode/parameters字段但允许缺省：Host自动绑定会话已选图片模型及其默认参数、已确认视频设置；已登记任务优先保留原配置，不因默认模型改变而改写旧请求。无需为补齐模型ID读取本地文件、扫描配置或要求用户重复选型号。显式传参仍校验原约束；视频生成时长必须声明，不猜默认时长。read仍返回可用模型的media_models（ID与能力），仅需显式换型号或核对创作能力时读取；通用工具schema不代表当前型号全部支持，不向用户倾倒原始目录JSON。read 读取真实进度、execution 授权清单与 next_action：payment_required=false 表示无需再确认生成内容，不能解释为未授权；approved_job_ids 是已获界面授权任务，run_job_ids/resume_job_ids 直接 run，compose_job_ids 直接 compose；有 next_action 时执行后 read 继续，不重复索要生成确认，只有 pending_approval_job_ids 才需新授权。read.recovery 返回确切来源ID的用户确认入口及旧film分镜补录动作，按它处理，不让用户去点成片工程节点。reconcile_job_ids 是结果未知而不是失败，只允许本次用户继续时 run 查询原任务一次，仍未知就暂停并报告 providerTask.id，不 sleep 猜冷却、不改模型重登记、不重复确认生成内容；read 同时返回原媒体任务及旧版脱离清单的 unassigned_generation_tasks；plan 先登记本阶段完整任务清单并 sealed，禁止漏镜；write 原子保存文稿和完成状态，保留独立剧本并自动收纳分镜；run 只执行已获界面授权的媒体任务或恢复原任务，不重复已完成项；compose 按全部镜头真实视频区间原子装配工程；fail 记录文稿阻塞。不能代替用户确认阶段、参数、角色图或生成内容。生成前只说明要生成的图片或视频及参数，不展示积分估算、不询问费用或要求接受未知报价。recommend_duration/prepare_confirmation/plan/repair_video_strategy/write/repair_timing/review_timing/fail 必须带 read 返回的 expected_revision；write 还必须带该任务来源文稿的 expected_source_content（script 来源为 root，其余文稿来源为 script），防止手动编辑后写入过期文稿，冲突后重读。新制作先recommend_duration(expected_revision,expected_source_content,timing,recommended_duration_ms,notes)：基于当前完整来源/已保存剧本逐事件估时，顺序累加、真实并行才重叠，推荐值不得小于内容时间线；不按总字数除语速，不从分镜合计倒推。read.next_action.required_arguments必须补齐，不能原样提交空预算；估时绑定确切来源正文，改稿后重新评估，非实测不得声称实测。之后prepare_confirmation(duration)展示内容驱动推荐，由用户确认，推荐不等于目标。内容估时超过目标会阻断进入分镜/新付费，按recovery.duration_conflict讨论延长或经用户明确同意的内容取舍，不把动作拆成更多短镜硬塞，不自动删词/加速/改目标；用户刚选自定义短片长或暂缓后暂停，不循环询问。已接单旧任务恢复保持原请求。state.timing.pacingWarnings中的连续3镜短于3秒仅为快剪风险提示，不是镜长下限；检查是否为刻意蒙太奇，优先保持同机位连续动作的完整性，不机械拉长或合并跨场镜头。目标 targetDurationMs 只能由用户在原生AskUserQuestion确认并由Host保存，禁止反推或改目标凑合计。分镜 write 必须带 timing.events 估时时间线（kind/startMs/endMs/description/basis，明确文本估计或实际音频依据，不能伪称实测），正文恰好一行“时长：N 秒”且等于 durationMs；顺序事件累加、可并行动作允许重叠，时间线不得超镜长。保存后 read 重读逐镜第二遍核算，再用 review_timing(job_id,expected_revision,expected_content,passed,notes,timing) 记录复核；仅当前正文和预算复核通过才能确认分镜、授权或新生成。分镜阶段修正已保存分镜用 write 并带 expected_content 做并发比对，修改后必须重新复核。成片阶段的旧分镜缺少规范时长行时，用 repair_timing(job_id,expected_revision,expected_content,timing) 补录；不要传 content，Host 仅规范化与已登记 durationMs 一致的时长元数据，保留完整对白动作，原子更新对应来源快照，保留所有媒体任务、授权、submitted 和供应商任务 ID；不回退阶段、不重建清单。repair_timing 后重新 read 并 review_timing。手工只改了等价时长元数据而收到 production_timing_repair_required，也走此路径；实际剧情、时长、来源或素材发生变化时不能用此路径绕过重新确认。冲突在 state.timing.issues 中给出镜号和差值，不删词、加速或暗改镜长。分镜必须有 durationMs 和从 1 连续编号的 order，镜序不依赖写入顺序或标题；视频用 members 声明镜头 job ID 与 sourceStartMs/sourceEndMs；media 为结构化生成请求，参考使用真实 nodeId 或依赖 jobId，不能虚构路径。视频按已公布能力选择：首尾帧模式挂first_frame+last_frame；多图参考模式仅reference_image，唯一主首帧primary=true，其余图辅助，实际prompt注明主图编号与非严格首尾控制；单图模式仅first_frame。不允许不支持的模式或超出实际参考数量。每个video还必须有continuity={sceneId,previousVideoJobId?,boundary,startState,endState,transitionIn,transitionOut}；片头opening，其余previousVideoJobId指镜序前一视频并自动建立依赖。同场连续边界startState逐项等于前镜endState；时间省略ellipsis说明变化原因，换场scene_change用新sceneId。状态写身份、食物/道具、位置、入场方向、动作进度，禁止机位变化偷换状态。transitionOut明确完成到哪一步及可剪切点，transitionIn说明如何接入，不写泛泛自然过渡、不默认叠化；不在镜尾新增动作或截断对白。同场视觉保持真实参考继承，不各镜独立文生图；动作连续边界必须继承实际剪辑尾帧。transitionOut写清前段已完成动作/对白、当前动作阶段和方向，transitionIn只接续本段后续剧情；实际画面与计划不符则暂停修订/验收，不假定模型已完成。Host将前段交接上下文、起终状态与本段衔接编入实际视频prompt，首帧图片只注入起点；实际视频正文合计不超2000字符，不截断。角色/场景/首帧图均须真实看图确认后才继续依赖视频；execution.continuity_issues列出缺口，不能绕过或把问题说成未授权。', inputSchema: { type: 'object', properties: { root_id: { type: 'string' }, action: { enum: ['initialize', 'read', 'recommend_duration', 'prepare_confirmation', 'plan', 'repair_video_strategy', 'write', 'repair_timing', 'review_timing', 'run', 'compose', 'fail'] }, expected_revision: { type: 'integer', minimum: 0 }, confirmation_kind: { enum: ['duration', 'advance', 'video_settings', 'segment_start', 'image_review', 'video_review', 'payment'] }, video_mode: { enum: ['text_to_video', 'image_to_video', 'last_frame_to_video', 'first_last_to_video', 'reference_image_to_video'] }, job_id: { type: 'string' }, jobs: { type: 'array', maxItems: 500, items: productionJobSchema }, remove_job_ids: { type: 'array', maxItems: 500, uniqueItems: true, items: { type: 'string' }, description: '仅plan：移除未提交、无成功产物且不再被任何任务依赖/引用的图片任务，供修订普通续拍清单时清理多余计划尾帧。保留原画布节点与文件，不删除成功素材或已接单记录。' }, sealed: { type: 'boolean' }, recommended_duration_ms: { type: 'integer', minimum: 1, maximum: 86400000 }, timing: productionTimingSchema, expected_content: { type: 'string', maxLength: 20000 }, passed: { type: 'boolean' }, notes: { type: 'string', minLength: 1, maxLength: 2000 }, content: { type: 'string', maxLength: 20000 }, expected_source_content: { type: 'string', maxLength: 20000 }, error: { type: 'string', maxLength: 2000 } }, required: ['root_id', 'action'], additionalProperties: false } },
  { name: 'canvas_get_selection', description: '读取用户当前选择的节点标识和节点内容；选中收纳组时同时返回组内成员，groupId 表示所属组，分组并未合并正文；精修任务必须先调用。选中的 HTML 节点会额外返回可直接写入的 artifact_path；用户要求往该容器放置或修改网页内容时，无论容器是否为空都复用此节点并提交，不要复制或再创建 HTML 节点。首次填充空网页或演示文稿容器时，本工具会先等待用户选择或跳过设计风格。', inputSchema: { type: 'object', properties: {}, additionalProperties: false } },
  { name: 'design_await_style_choice', description: '等待用户选择或跳过设计风格；选择完成后在同一轮继续。', inputSchema: { type: 'object', properties: {}, additionalProperties: false } },
  { name: 'canvas_create_html', description: CREATE_HTML_DESCRIPTION + CREATE_SLIDE_DESCRIPTION, inputSchema: { type: 'object', properties: { title: { type: 'string' }, x: { type: 'number' }, y: { type: 'number' }, width: { type: 'number', exclusiveMinimum: 0 }, height: { type: 'number', exclusiveMinimum: 0 }, pass_through: { type: 'boolean' }, slide_index: { type: 'integer', minimum: 1, description: 'PPTX 页序。slide_deck 必填且唯一；其他设计类型请省略，误传合法值时忽略。' }, style_source: { type: 'string', enum: ['inherited'], description: '仅用于 edit-existing-deck，表示页面继承源 PPTX 的已验证 DESIGN.md。' } }, additionalProperties: false } },
  { name: 'canvas_create_text', description: '创建可编辑的备忘、剧本或分镜文本节点。已有选中文本时用 canvas_update_node 原位修改，不新建副本。content 使用 Markdown；新建分镜等下游文稿时传 source_node_id，自动沿用来源文本的尺寸和字号并记录正文快照，避免固定小卡片在缩放后不可读；传 text_role=storyboard 可在同一次创建中原子保存本镜正文、角色与来源，按镜增量写回，不先写整份工作稿。传 source_node_id 时应省略 x/y，由 Host 在来源右侧按固定三列网格排列；placement_node_id 可指定当前视觉设定等触发文稿，来源关联仍由 source_node_id 决定。', inputSchema: { type: 'object', properties: { title: { type: 'string' }, content: { type: 'string', maxLength: 20000 }, text_role: { type: 'string', enum: [...textRoles], description: '本次创建的文稿角色，默认 note。分镜传 storyboard，与正文和来源一起原子保存。' }, source_node_id: { type: 'string', description: '来源文本节点 ID。未显式指定的宽高及文字样式继承来源，并记录 sourceNodeId/sourceContent。' }, placement_node_id: placementNodeSchema, x: { type: 'number' }, y: { type: 'number' }, width: { type: 'number', exclusiveMinimum: 0 }, height: { type: 'number', exclusiveMinimum: 0 } }, anyOf: [{ required: ['source_node_id'] }, { required: ['x', 'y'] }], additionalProperties: false } },
  { name: 'canvas_add_artifact_asset', description: '把工作区内已有图片安全复制到指定 HTML Artifact，并返回可直接写入 HTML/CSS 的相对路径。', inputSchema: { type: 'object', properties: { node_id: { type: 'string' }, source_path: { type: 'string' } }, required: ['node_id', 'source_path'], additionalProperties: false } },
  { name: 'canvas_commit_html', description: '验证 HTML 节点的 index.html 并提交到画布。' + HTML_ARTIFACT_SIZE_HINT, inputSchema: { type: 'object', properties: { node_id: { type: 'string' }, allow_duplicate: { type: 'boolean', description: '仅当用户明确要求完全重复页面时设为 true。' } }, required: ['node_id'], additionalProperties: false } },
  { name: 'canvas_prepare_pptx', description: '依据当前设计画布中按 slide_index 排序的 HTML 页面生成可编辑 PPTX 导出清单，返回 manifest_path 和页数；只适用于 slide_deck。', inputSchema: { type: 'object', properties: {}, additionalProperties: false } },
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
    description: '将本次成功生成或明确复用的分镜、角色图、场景图、分镜图或视频片段，按来源剧本自动收入独立收纳组。source_node_id 必须是当前画布真实来源文本ID，node_ids 只传本批真实节点ID；storyboards 必须是该来源的 storyboard 文本，clips 允许空白占位或已填充的图片与视频混合，占位容器创建时即入组，不等生成完成；入组不改变 empty 标记或制作状态。用同一个稳定 segment_id 将本段首帧、计划尾帧、实际剪辑尾帧与视频放在同组，segment_title 是展示名称（如片段 01），不得按图片/视频类型拆开；其余类别必须是已填充图片。Host 按来源ID、类别及片段ID复用分组，不按相似标题猜测；支持追加、重试、重命名后复用。已有其他分组的素材保留原归属并在 preserved_node_ids 返回，不强制挪组。必须检查 grouping_complete=true、group_on_main_canvas=true 才能宣称全部归组成功；false 时按返回的真实归属处理，不能把调用成功当作归组完成。不合并或复制素材，不改原文、文件或尺寸；分镜和片段组的新成员自动避让网格排列，已有成员坐标不变。不创建空组、不支持嵌套；缺节点、跨来源分镜、锁定、忙碌或容量超限整体失败。生成流程中自动调用，无需让用户手动分组。',
    inputSchema: { type: 'object', properties: {
      source_node_id: { type: 'string' }, placement_node_id: placementNodeSchema, kind: { enum: ['storyboards', 'characters', 'scenes', 'keyframes', 'clips'] },
      segment_id: { type: 'string', minLength: 1, maxLength: 128, pattern: '^[a-zA-Z0-9][a-zA-Z0-9_-]*$', description: 'kind=clips 时必填：同段稳定身份，原生制作用视频 job ID；独立制作用首次视频节点 ID，重做仍沿用。其他类别不传。' },
      segment_title: { type: 'string', minLength: 1, maxLength: 100, description: 'kind=clips 的片段展示名；不作为匹配依据，重命名后仍复用原组。' },
      node_ids: { type: 'array', minItems: 1, maxItems: MAX_CANVAS_GROUP_MEMBERS, uniqueItems: true, items: { type: 'string' } },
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
    if (scoped.name === 'canvas_create_html' && designType !== 'slide_deck') {
      delete scoped.inputSchema.properties!.slide_index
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
  private readonly catalogGet?: CatalogGet
  private readonly usedLogoTemplates = new Map<string, Set<string>>()
  private readonly logoBatchPending = new Map<string, Promise<void>>()
  private readonly styleChoiceWaiters = new Map<string, Set<() => void>>()

  constructor(options: { production?: CanvasProductionService; service: DesignCanvasService; session(headers: Record<string, unknown>): string; changed: Changed; capture: Capture; juryChanged: JuryChanged; catalogGet?: CatalogGet }) {
    this.service = options.service
    this.production = options.production
    this.session = options.session
    this.changed = options.changed
    this.capture = options.capture
    this.juryChanged = options.juryChanged
    this.catalogGet = options.catalogGet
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
    const current = await this.service.styleChoice(sessionId)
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
      const pool = await loadLogoCatalogPool(this.catalogGet)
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
          const detail = await loadDesignCatalogDetail(candidate.ref.id, this.catalogGet)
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
      const templates = await searchDesignCatalogTemplates(args.query as string ?? 'logo', args.page as number ?? 1, this.catalogGet)
      return { templates }
    }
    if (name === 'design_catalog_detail') {
      if (typeof args.id !== 'string' || !args.id.trim() || args.id.length > 200) throw new Error('invalid_design_catalog_id')
      if (/^catalog-[a-f0-9]{12}$/i.test(args.id.trim())) throw new Error('invalid_design_catalog_template_id: expected templateRef.id, received a resource version')
      return { template: await loadDesignCatalogDetail(args.id, this.catalogGet) }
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
