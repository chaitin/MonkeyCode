/**
 * [INPUT]: 依赖设计领域的节点、资源和图片能力类型。
 * [OUTPUT]: 定义画布工具、通知、操作、媒体任务和可选功能状态，包含可选的图片结果标题和工作流真实 PPTX 导出动作。
 * [POS]: 设计进程、宿主与界面的共享契约；恢复任务可携带原图和后处理阻塞原因。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
import type { VideoMode } from './models.ts'
import type { CanvasProduction } from './production.ts'

export const DESIGN_CANVAS_SCHEMA_VERSION = 1 as const
/** 单次画布批操作的条数上限，保证一次 apply 原子落盘。 */
export const MAX_CANVAS_BATCH_OPERATIONS = 1024
/** 单个收纳组的成员上限：撤销「删除分组」要在一个批次里重建分组节点和全部成员，必须留在批操作上限以内。 */
export const MAX_CANVAS_GROUP_MEMBERS = MAX_CANVAS_BATCH_OPERATIONS - 1
/** 工程导出按小块落盘，不受本地上传 30 MiB 限额影响；总量仅保留磁盘资源保护上限。 */
export const CANVAS_EXPORT_CHUNK_BYTES = 512 * 1024
export const MAX_CANVAS_EXPORT_BYTES = 16 * 1024 ** 3
/** 界面媒体二进制分块的凭证与偏移；会话沿用 CAPABILITY_SESSION_HEADER。 */
export const CANVAS_UPLOAD_ID_HEADER = 'X-MonkeyAI-Upload-ID'
export const CANVAS_UPLOAD_OFFSET_HEADER = 'X-MonkeyAI-Upload-Offset'
export type CanvasMediaUploadFormat = 'mp4' | 'webm' | 'wav' | 'mp3' | 'm4a' | 'png' | 'jpeg' | 'webp' | 'gif' | 'svg'
export interface CanvasExtractedMediaImport {
  groupId?: string
  video: { uploadId: string; name: string }
  audio: { uploadId: string; name: string }
  x: number; y: number; width: number; height: number; durationMs: number
}
export type CanvasMediaImportSource = { dataUrl: string; uploadId?: never } | { uploadId: string; dataUrl?: never }
export type CanvasExportUploadRequest =
  | { action: 'begin'; format: CanvasMediaUploadFormat; bytes: number; purpose?: 'import' }
  | { action: 'append'; uploadId: string; offset: number; data: string }
  | { action: 'cancel'; uploadId: string }
export const DESIGN_CANVAS_TOOLS = [
  'canvas_get_document',
  'canvas_production',
  'canvas_get_selection',
  'design_await_style_choice',
  'canvas_create_html',
  'canvas_create_text',
  'canvas_add_artifact_asset',
  'canvas_commit_html',
  'canvas_prepare_pptx',
  'canvas_export_pptx',
  'canvas_capture_preview',
  'design_jury_submit',
  'canvas_create_image',
  'canvas_create_video',
  'canvas_compose_media_project',
  'canvas_create_layer_group',
  'canvas_group_story_assets',
  'canvas_update_node',
  'canvas_delete_node',
  'design_catalog_search',
  'design_catalog_detail',
  'design_catalog_logo_batch',
] as const

/** 设计能力（apps/design-provider）的能力 ID 与引擎用的两个服务 */
export const DESIGN_CAPABILITY_ID = 'design'
export const DESIGN_CANVAS_MCP_NAME = 'monkeyai-canvas'
export const DESIGN_MEDIA_MCP_NAME = 'monkeyai-media'
/** 给界面的服务（agent: false），经 runtime 的 /cap 调用；参数与原来的 ACP 方法同形，会话用 sessionId */
export const DESIGN_UI_MCP_NAME = 'monkeyai-design'
export const DESIGN_UI_TOOLS = [
  'design_fonts',
  'canvas_export_pptx',
  'canvas_render_slide',
  'design_features',
  'design_catalog',
  'design_catalog_detail',
  'design_state',
  'design_style_decision',
  'design_system_set',
  'canvas_production',
  'canvas_get',
  'canvas_apply',
  'canvas_duplicate',
  'canvas_select',
  'canvas_selected_sources',
  'canvas_import_image',
  'canvas_import_video',
  'canvas_import_audio',
  'canvas_import_extracted_media',
  'canvas_upload_status',
  'canvas_export_upload',
  'canvas_append_media_project',
  'canvas_import_project_source',
  'canvas_append_video_images',
  'canvas_append_video_image',
  'canvas_inspect_gif',
  'canvas_expand_gif_timeline',
  'canvas_export_video_gif',
  'canvas_create_image',
  'canvas_create_video',
  'canvas_create_media_project',
  'canvas_create_text',
  'canvas_create_html',
  'canvas_update_html',
  'canvas_html_image_media',
  'canvas_media',
  'canvas_generate_media',
  'canvas_resume_media',
  'canvas_prepare_pptx',
  'design_resource_media',
] as const
/** 界面服务推的通知：画布改动（CanvasChangedNotification）、评审结果（CanvasJuryResult）、设计状态（{ sessionId, design }） */
export const DESIGN_CANVAS_CHANGED = 'notifications/monkeyai/canvas/changed'
export const DESIGN_CANVAS_ACTIVITY = 'notifications/monkeyai/canvas/activity'
export const DESIGN_JURY_CHANGED = 'notifications/monkeyai/canvas/jury'
export const DESIGN_COMMAND_PROGRESS = 'notifications/monkeyai/design/command-progress'
export const DESIGN_STATE_CHANGED = 'notifications/monkeyai/design/state'
/** canvas_media 的进度走 MCP progress：message 是阶段（identifying、generating、compositing），progress/total 是第几层/共几层 */
export const DESIGN_MEDIA_STAGES = ['identifying', 'generating', 'compositing'] as const

export interface CanvasDocument {
  /** 旧文档读取为 0；每次原子提交推进一次。 */
  revision?: number
  schemaVersion: typeof DESIGN_CANVAS_SCHEMA_VERSION
  id: string
  title: string
  nodes: CanvasNode[]
  /** 当前画布中各类容器最近一次手动调整的长边尺寸。 */
  containerLongEdges?: Partial<Record<Exclude<CanvasNode['type'], 'group'>, number>>
  createdAt: number
  updatedAt: number
}

export interface CanvasNodeBase {
  id: string
  type: 'image' | 'html' | 'video' | 'audio' | 'text' | 'media-project' | 'group'
  x: number
  y: number
  width: number
  height: number
  zIndex: number
  title?: string
  locked?: boolean
  hidden?: boolean
  /** 所属收纳组；成员保留世界坐标，不与图片图层 layerGroupId 混用。 */
  groupId?: string
}

export const MAX_IMAGE_MARKUPS = 200
export const MAX_IMAGE_MARKUP_POINTS = 2_000
export const MAX_IMAGE_MARKUP_TEXT = 200

/** 画在图片容器上的标注。坐标相对容器可见区域，不写入原图像素。 */
export type ImageMarkup = ImageBrushMarkup | ImageShapeMarkup | ImageTextMarkup

export interface ImageBrushMarkup {
  id: string
  kind: 'brush'
  color: string
  /** 线宽占容器短边的比例，随容器缩放。 */
  size: number
  opacity: number
  points: CanvasPoint[]
}

export interface ImageShapeMarkup {
  id: string
  kind: 'rectangle' | 'ellipse' | 'line' | 'arrow'
  color: string
  /** 线宽占容器短边的比例，随容器缩放。 */
  strokeWidth: number
  x: number
  y: number
  /** 直线和箭头的宽高可以是负的，表示从起点指向反方向。 */
  width: number
  height: number
}

export interface ImageTextMarkup {
  id: string
  kind: 'text'
  color: string
  x: number
  y: number
  width: number
  height: number
  text: string
  /** 字号占容器高度的比例，随容器缩放。 */
  fontSize: number
  fontWeight: 400 | 600 | 700
}

export interface ImageCanvasNode extends CanvasNodeBase {
  type: 'image'
  source: string
  /** 由用户创建、尚未填充内容的空白图片容器。 */
  empty?: boolean
  preview?: string
  rotation?: number
  flipX?: boolean
  flipY?: boolean
  opacity?: number
  crop?: CanvasCrop
  mask?: CanvasPoint[]
  /** 叠在原图上的画笔、图形和文字，不改原文件。 */
  markups?: ImageMarkup[]
  layerGroupId?: string
  layerKind?: 'background' | 'object' | 'text' | 'effect'
  compositeKey?: string
  compositeError?: string
}

export interface CanvasPoint { x: number; y: number }
export interface CanvasBezierAnchor { point: CanvasPoint; handleIn?: CanvasPoint; handleOut?: CanvasPoint }
export interface CanvasCrop { x: number; y: number; width: number; height: number }

export interface HtmlCanvasNode extends CanvasNodeBase {
  type: 'html'
  entry: string
  /** 用户预建、尚未填入实际页面内容的 HTML 容器。 */
  empty?: boolean
  /** PPTX 页序，从 1 开始，与最终 .pptx 一致。封面是 1。只有 slide_deck 使用。 */
  slideIndex?: number
  /** 页面创建后、HTML 首次提交前的草稿状态。 */
  draft?: boolean
  preview?: string
  passThrough?: boolean
  contentWidth?: number
  contentHeight?: number
}

export interface VideoGenerationParameters {
  model?: string
  aspectRatio?: string
  resolution?: string
  durationSeconds?: number
  generateAudio?: boolean
  seed?: number
  fps?: number
}

/** 画布输入框的结构化生成请求，不经过 Agent 改写参数。 */
export type CanvasGenerationInput = { nodeId: string; prompt: string } & (
  | { kind: 'image'; model?: string; referenceNodeId?: string; parameters: { aspect_ratio: string; quality: '1K' | '2K' | '4K'; count: 1 } }
  | { kind: 'video'; model: string; mode: VideoMode; references: Array<{ role: 'first_frame' | 'last_frame' | 'reference_image' | 'reference_audio' | 'reference_video'; source_path: string; start_seconds?: number; require_audio?: boolean }>; parameters: { aspect_ratio?: string; resolution?: string; duration_seconds?: number; generate_audio?: boolean; seed?: number } }
)

export interface VideoCanvasVersion {
  id: string
  source: string
  createdAt: number
  action: 'generated' | 'trimmed' | 'restored'
  durationMs?: number
  trimStartMs?: number
  trimEndMs?: number
  parameters?: VideoGenerationParameters
  colorGrading?: VideoColorGrading
  subtitles?: VideoSubtitle[]
  audioTracks?: VideoAudioTrack[]
}

export interface VideoColorLut {
  name: string
  size: number
  domainMin: [number, number, number]
  domainMax: [number, number, number]
  /** RGB 三元组，红色索引变化最快（.cube 顺序）。 */
  data: number[]
}

export interface VideoColorGrading {
  lut?: VideoColorLut
  lutIntensity: number
  vibrance: number
  saturation: number
  temperature: number
  tint: number
  hue: number
  brightness: number
  exposure: number
  contrast: number
  blacks: number
  whites: number
  highlights: number
  shadows: number
  sharpen: number
  clarity: number
  smooth: number
  blur: number
  grain: number
  vignette: number
  atmosphere: number
  bloom: number
  dehaze: number
}

export interface VideoWatermark {
  text: string
  fontFamily: string
  fontWeight: 'regular' | 'medium' | 'semibold' | 'bold'
  fontSize: number
  color: string
  opacity: number
  rotation: number
  layout: 'single' | 'tiled'
  /** 单个水印的九宫格位置，锚点为对应九分区域左上角；省略时居中。 */
  position?: 'top-left' | 'top-center' | 'top-right' | 'middle-left' | 'center' | 'middle-right' | 'bottom-left' | 'bottom-center' | 'bottom-right'
  spacing: number
  shadow: boolean
}

export interface VideoSequenceCanvas {
  width: number
  height: number
  fit: 'contain' | 'cover'
  /** 裁剪对齐位置，0 为左/上，1 为右/下。 */
  positionX: number
  positionY: number
}

export interface VideoTimelineClip {
  id: string
  source: string
  title?: string
  startMs: number
  durationMs: number
}

/** 非破坏性附加音轨，音频素材区间与挂载位置分别保存。 */
export interface VideoAudioTrack {
  id: string
  source: string
  title?: string
  /** 挂载位置相对原视频，裁剪视频不改动此时间。 */
  startMs: number
  sourceStartMs: number
  sourceEndMs: number
  sourceDurationMs: number
  volume: number
  muted?: boolean
}

/** 轻量视频字幕；位置是画面中的中心点比例，字号以 1080px 画面高度为基准，时间相对原视频。 */
export interface VideoSubtitle {
  id: string
  text: string
  x: number
  y: number
  fontFamily: string
  fontSize: number
  fontWeight: number
  color: string
  backgroundColor?: string
  startMs: number
  /** 不设置结束时间时持续到视频结尾。 */
  endMs?: number
}

export interface VideoCanvasNode extends CanvasNodeBase {
  type: 'video'
  /** 提示词自动命名可随生成更新；手动命名不被自动覆盖。 */
  titleSource?: 'prompt' | 'user'
  /** 空白视频容器在生成结果写回前没有 source。 */
  source?: string
  empty?: boolean
  durationMs?: number
  trimStartMs?: number
  trimEndMs?: number
  parameters?: VideoGenerationParameters
  versions?: VideoCanvasVersion[]
  watermark?: VideoWatermark
  colorGrading?: VideoColorGrading
  subtitles?: VideoSubtitle[]
  audioTracks?: VideoAudioTrack[]
  clips?: VideoTimelineClip[]
  /** GIF 输出画幅与裁剪设置，独立于画布上容器的显示尺寸。 */
  sequenceCanvas?: VideoSequenceCanvas
  /** GIF 时间轴导出循环次数；0 表示无限循环。 */
  loopCount?: number
}

export interface AudioCanvasNode extends CanvasNodeBase {
  type: 'audio'
  source: string
  durationMs: number
  trimStartMs?: number
  trimEndMs?: number
}

export interface CanvasTextStyle {
  fontFamily: string
  fontSize: number
  fontWeight: number
  color: string
  textAlign: 'left' | 'center' | 'right'
  lineHeight: number
  letterSpacing: number
  backgroundColor?: string
  opacity?: number
}

export type CanvasTextRole = 'note' | 'outline' | 'script' | 'storyboard' | 'assets'
export interface CanvasTextVersion {
  content: string
  contentFormat?: 'plain' | 'markdown'
  textRole?: CanvasTextRole
  createdAt: number
}

export interface TextCanvasNode extends CanvasNodeBase, CanvasTextStyle {
  /** 本次独立操作，仅由专用工具更新。 */
  production?: CanvasProduction
  /** 旧版制作元数据原样保留，仅存档，不参与新操作的授权或执行。 */
  archivedProduction?: Record<string, unknown>
  type: 'text'
  content: string
  contentFormat?: 'plain' | 'markdown'
  textRole?: CanvasTextRole
  sourceNodeId?: string
  sourceContent?: string
  versions?: CanvasTextVersion[]
}

export type MediaProjectKind = 'video' | 'audio'
export type MediaProjectTrackKind = 'video' | 'audio' | 'text' | 'subtitle'

/** 效果按类别分组展示，强度统一为 0–1，渲染时映射到着色器参数。 */
export type MediaProjectEffectKind =
  | 'brightness' | 'contrast' | 'saturation' | 'warm' | 'cool'
  | 'vintage' | 'mono' | 'invert'
  | 'blur' | 'sharpen' | 'grain' | 'vignette' | 'glow'
  | 'motion-blur' | 'radial-blur'
  | 'chromatic' | 'shadow'

export type MediaProjectEffectParameter = 'value' | 'radius' | 'amount' | 'size' | 'midpoint' | 'feather' | 'angle' | 'distance' | 'centerX' | 'centerY' | 'offsetX' | 'offsetY' | 'blur' | 'opacity'

/** 专属参数的单位和范围由效果类型决定；同时用于编辑器控件和持久化校验。 */
export const MEDIA_PROJECT_EFFECT_PARAMETERS: Record<MediaProjectEffectKind, Partial<Record<MediaProjectEffectParameter, { min: number; max: number; default: number; step?: number; unit?: string }>>> = {
  brightness: { value: { min: -100, max: 100, default: 100 } },
  contrast: { value: { min: 0, max: 200, default: 200, unit: '%' } },
  saturation: { value: { min: 0, max: 200, default: 200, unit: '%' } },
  warm: {}, cool: {}, vintage: {}, mono: {}, invert: {},
  blur: { radius: { min: 0, max: 100, default: 17, unit: 'px' } },
  sharpen: { amount: { min: 0, max: 200, default: 100, unit: '%' }, radius: { min: .1, max: 10, default: 1.5, step: .1, unit: 'px' } },
  grain: { amount: { min: 0, max: 100, default: 100, unit: '%' }, size: { min: .5, max: 5, default: 1, step: .1, unit: 'px' } },
  vignette: { amount: { min: 0, max: 100, default: 100, unit: '%' }, midpoint: { min: 0, max: 100, default: 36, unit: '%' }, feather: { min: 0, max: 100, default: 54, unit: '%' } },
  glow: { radius: { min: 0, max: 100, default: 16, unit: 'px' }, amount: { min: 0, max: 300, default: 100, unit: '%' } },
  'motion-blur': { angle: { min: 0, max: 360, default: 0, unit: '°' }, distance: { min: 0, max: 100, default: 20, unit: 'px' } },
  'radial-blur': { amount: { min: 0, max: 100, default: 100, unit: '%' }, centerX: { min: 0, max: 100, default: 50, unit: '%' }, centerY: { min: 0, max: 100, default: 50, unit: '%' } },
  chromatic: { amount: { min: 0, max: 50, default: 5, step: .5, unit: 'px' }, angle: { min: 0, max: 360, default: 0, unit: '°' } },
  shadow: { offsetX: { min: -100, max: 100, default: 5, unit: 'px' }, offsetY: { min: -100, max: 100, default: 5, unit: 'px' }, blur: { min: 0, max: 100, default: 10, unit: 'px' }, opacity: { min: 0, max: 100, default: 80, unit: '%' } },
}

export interface MediaProjectEffect {
  kind: MediaProjectEffectKind
  intensity: number
  enabled?: boolean
  params?: Partial<Record<MediaProjectEffectParameter, number>>
}

/** 转场挂在片段起始边界，作用于它与前一个相邻片段之间的过渡。 */
export type MediaProjectTransitionKind = 'cross-dissolve' | 'fade-black' | 'fade-white' | 'wipe' | 'slide' | 'push' | 'zoom'

export interface MediaProjectTransition {
  kind: MediaProjectTransitionKind
  durationMs: number
}

/** 媒体片段相对工程画面的变换；位置为中心点比例，缩放相对适配后的画面。 */
export interface MediaProjectTransform {
  x: number
  y: number
  scaleX: number
  scaleY: number
  rotation: number
  opacity: number
  fitMode: 'contain' | 'cover' | 'stretch'
  /** 原素材内的归一化裁剪区域，宽高至少 5% 且不越源边界；省略表示完整素材。 */
  crop?: CanvasCrop
  /** 适配后画面的圆角，使用工程像素，不改变源素材。 */
  borderRadius?: number
}

export interface MediaProjectSpeedKeyframe {
  id: string
  /** 与原版速度引擎一致，曲线坐标使用素材内相对时间（秒）。 */
  time: number
  speed: number
  easing: 'linear' | 'ease-in-out' | 'easeInQuad' | 'easeOutQuad' | 'easeInOutCubic' | 'easeInQuart' | 'easeInCubic' | 'easeOutCubic' | 'easeInExpo' | 'easeOutExpo'
}
export interface MediaProjectFreezeFrame {
  id: string
  sourceTime: number
  startTime: number
  duration: number
}
export interface MediaProjectSpeedRamp {
  originalDuration: number
  keyframes: MediaProjectSpeedKeyframe[]
  freezeFrames: MediaProjectFreezeFrame[]
  pitchCorrection: boolean
}

/** 音频条上的音量点。timeMs 相对片段起点；两点之间线性过渡，点外保持相邻点的响度。 */
export const MEDIA_PROJECT_VOLUME_KEYFRAME_LIMIT = 64
export interface MediaProjectVolumeKeyframe {
  id: string
  timeMs: number
  /** 与片段音量同一尺度，0–2。时间线上的线把 0–1 画满片段高度。 */
  volume: number
}
export const MEDIA_PROJECT_BLEND_MODES = ['normal', 'multiply', 'screen', 'overlay', 'darken', 'lighten', 'color-dodge', 'color-burn', 'hard-light', 'soft-light', 'difference', 'exclusion'] as const
export type MediaProjectBlendMode = typeof MEDIA_PROJECT_BLEND_MODES[number]

export const MAX_MEDIA_PROJECT_MASKS = 8
export interface MediaProjectMask {
  id: string
  shape: 'rectangle' | 'ellipse' | 'polygon'
  /** 原素材内归一化坐标；矩形为两角，椭圆为中心及半径点，多边形为3–16顶点。 */
  points: CanvasPoint[]
  /** 原素材像素，0–100。 */
  feathering: number
  /** 原素材像素，−100–100。 */
  expansion: number
  /** 蒙版 Alpha，0–1；多个蒙版顺序相乘。 */
  opacity: number
  inverted: boolean
}

export interface MediaProjectChromaKey {
  enabled: boolean
  keyColor: { r: number; g: number; b: number }
  /** 原版归一化参数，各值均为 0–1。 */
  tolerance: number
  edgeSoftness: number
  spillSuppression: number
}

export interface MediaProjectMediaClip {
  id: string
  kind: 'video' | 'audio' | 'image'
  source: string
  title?: string
  startMs: number
  durationMs: number
  sourceStartMs?: number
  sourceEndMs?: number
  volume?: number
  /** 相对片段起点的音量点。有点时播放和导出用这条线，不再用恒定音量。 */
  volumeKeyframes?: MediaProjectVolumeKeyframe[]
  speed?: number
  reversed?: boolean
  speedRamp?: MediaProjectSpeedRamp
  blendMode?: MediaProjectBlendMode
  /** 原版混合不透明度，0–100，独立于变换不透明度。 */
  blendOpacity?: number
  effects?: MediaProjectEffect[]
  transform?: MediaProjectTransform
  colorGrading?: VideoColorGrading
  /** 随视频片段保留的容器字幕，时间仍相对原视频，跟随片段裁剪与变速。 */
  subtitles?: VideoSubtitle[]
  /** 源容器音轨快照，供素材库再次添加；播放使用已拆出的独立音轨。 */
  audioTracks?: VideoAudioTrack[]
  chromaKey?: MediaProjectChromaKey
  masks?: MediaProjectMask[]
  transition?: MediaProjectTransition
}

export interface MediaProjectTextStyle extends CanvasTextStyle {
  fontStyle?: 'normal' | 'italic'
  textDecoration?: 'none' | 'underline'
  strokeColor?: string
  strokeWidth?: number
  shadowColor?: string
  shadowOffsetX?: number
  shadowOffsetY?: number
  shadowBlur?: number
  scaleX?: number
  scaleY?: number
  /** 文本在媒体工程舞台中的中心点比例；旧数据省略时沿用字幕默认位置。 */
  x?: number
  y?: number
  rotation?: number
}

export interface MediaProjectTextClip {
  id: string
  kind: 'text'
  text: string
  startMs: number
  durationMs: number
  style: MediaProjectTextStyle
  blendMode?: MediaProjectBlendMode
  blendOpacity?: number
}

export type MediaProjectClip = MediaProjectMediaClip | MediaProjectTextClip

export interface MediaProjectTrack {
  id: string
  kind: MediaProjectTrackKind
  name: string
  muted?: boolean
  hidden?: boolean
  locked?: boolean
  clips: MediaProjectClip[]
}

export interface MediaProjectCanvasNode extends CanvasNodeBase {
  type: 'media-project'
  /** 创建请求回执独立于可编辑轨道，重试不覆盖人工剪辑。 */
  creationInput?: { nodeIds: string[]; title: string }
  projectKind: MediaProjectKind
  durationMs: number
  tracks: MediaProjectTrack[]
}

export interface GroupCanvasNode extends CanvasNodeBase {
  type: 'group'
}

export type CanvasNode = ImageCanvasNode | HtmlCanvasNode | VideoCanvasNode | AudioCanvasNode | TextCanvasNode | MediaProjectCanvasNode | GroupCanvasNode

export interface CanvasNodeCommonPatch {
  x?: number
  y?: number
  width?: number
  height?: number
  zIndex?: number
  title?: string | null
  locked?: boolean
  hidden?: boolean
  groupId?: string | null
}

export type CanvasNodePatch =
  | (CanvasNodeCommonPatch & { type: 'image'; source?: string; preview?: string | null; rotation?: number; flipX?: boolean; flipY?: boolean; opacity?: number; crop?: CanvasCrop | null; mask?: CanvasPoint[] | null; markups?: ImageMarkup[] | null; layerGroupId?: string | null; layerKind?: ImageCanvasNode['layerKind'] | null; compositeKey?: string; compositeError?: string | null })
  | (CanvasNodeCommonPatch & { type: 'html'; entry?: string; empty?: boolean | null; draft?: boolean; preview?: string | null; passThrough?: boolean })
  | (CanvasNodeCommonPatch & { type: 'video'; source?: string; empty?: boolean | null; durationMs?: number | null; trimStartMs?: number | null; trimEndMs?: number | null; parameters?: VideoGenerationParameters | null; versions?: VideoCanvasVersion[]; watermark?: VideoWatermark | null; colorGrading?: VideoColorGrading | null; subtitles?: VideoSubtitle[] | null; audioTracks?: VideoAudioTrack[] | null; clips?: VideoTimelineClip[]; sequenceCanvas?: VideoSequenceCanvas | null; loopCount?: number | null })
  | (CanvasNodeCommonPatch & { type: 'audio'; source?: string; durationMs?: number; trimStartMs?: number | null; trimEndMs?: number | null })
  | (CanvasNodeCommonPatch & { type: 'text'; production?: CanvasProduction | null; content?: string; contentFormat?: 'plain' | 'markdown' | null; textRole?: CanvasTextRole | null; sourceNodeId?: string | null; sourceContent?: string | null; fontFamily?: string; fontSize?: number; fontWeight?: number; color?: string; textAlign?: CanvasTextStyle['textAlign']; lineHeight?: number; letterSpacing?: number; backgroundColor?: string | null; opacity?: number })
  | (CanvasNodeCommonPatch & { type: 'media-project'; projectKind?: MediaProjectKind; durationMs?: number; tracks?: MediaProjectTrack[] })
  | (CanvasNodeCommonPatch & { type: 'group' })

export type CanvasAtomicOperation =
  | { type: 'node.create'; node: CanvasNode }
  | { type: 'node.move'; nodeId: string; x: number; y: number }
  | { type: 'node.resize'; nodeId: string; width: number; height: number; userInitiated?: boolean }
  | { type: 'node.update'; nodeId: string; patch: CanvasNodePatch }
  | { type: 'node.delete'; nodeId: string }
  | { type: 'node.reorder'; nodeId: string; zIndex: number }

export type CanvasOperation = CanvasAtomicOperation | { type: 'node.batch'; operations: CanvasAtomicOperation[] }

export interface CanvasGetRequest { sessionId: string }
export interface CanvasGenerationTask {
  request: CanvasGenerationInput
  status: 'running' | 'failed'
  resumable: boolean
  providerTask?: { id: string; modelId: string }
  error?: string
  blocked?: { stage: 'postprocess'; reason: import('./image-processing.ts').ImageUnavailableReason }
  sourcePath?: string
}
export interface CanvasActivityNotification {
  sessionId: string
  revision: number
  tasks: Array<{ nodeId: string; kind: 'generating' | 'processing' }>
}
export interface CanvasGetResponse { document: CanvasDocument; generationTasks?: CanvasGenerationTask[]; activity?: CanvasActivityNotification; features?: import('./image-processing.ts').DesignFeatures }
export interface CanvasApplyRequest { sessionId: string; operation: CanvasOperation }
export interface CanvasApplyResponse { document: CanvasDocument }
export interface CanvasEraseStroke { points: CanvasPoint[]; radius: number }
export interface CanvasMediaRequest {
  sessionId: string
  nodeId: string
  action: 'remove_background' | 'extract_layers' | 'upscale' | 'repair' | 'crop' | 'pen_cutout' | 'grid_slice' | 'erase'
  /** 图片工具为新建或写回的结果指定的标题。旧客户端可省略。 */
  resultTitle?: string
  /** 去背景只能返回尽力处理结果时，使用带复核提示的标题。 */
  bestEffortTitle?: string
  crop?: CanvasCrop
  columns?: number[]
  rows?: number[]
  mask?: CanvasPoint[]
  path?: CanvasBezierAnchor[]
  points?: CanvasPoint[]
  strokes?: CanvasEraseStroke[]
  radius?: number
  replaceNodeId?: string
  prompt?: string
  layers?: Array<{ name: string; description: string; kind: 'background' | 'object' | 'text' | 'effect'; bounds?: { x: number; y: number; width: number; height: number } }>
}
export interface CanvasMediaResponse { document: CanvasDocument; nodeIds: string[] }
export interface CanvasMediaProgressNotification {
  sessionId: string
  nodeId: string
  stage: 'identifying' | 'generating' | 'compositing'
  current?: number
  total?: number
}
export interface CanvasSelection {
  nodeIds: string[]
  focusedNodeId?: string
}

export interface CanvasSelectionSetRequest extends CanvasSelection { sessionId: string }
export interface CanvasSelectionSetResponse { selection: CanvasSelection }

export interface CanvasHtmlUpdateRequest {
  sessionId: string
  nodeId: string
  content: string
  expectedContent: string
}

export interface CanvasHtmlUpdateResponse { document: CanvasDocument }

export interface CanvasHtmlImageMediaRequest {
  sessionId: string
  nodeId: string
  assetPath: string
  action: 'remove_background' | 'upscale' | 'repair'
}

export type CanvasCompositeMode = 'current' | 'align'

export interface CanvasPreviewLayer {
  nodeId: string
  type: 'image' | 'html'
  path: string
  x: number
  y: number
  width: number
  height: number
  zIndex: number
  rotation?: number
  flipX?: boolean
  flipY?: boolean
  opacity?: number
  crop?: CanvasCrop
  mask?: CanvasPoint[]
  contentWidth?: number
  contentHeight?: number
}

export interface CanvasPreviewRequestNotification {
  requestId: string
  sessionId: string
  nodeId: string
  path: string
  width: number
  height: number
  compositeMode?: CanvasCompositeMode
  layers?: CanvasPreviewLayer[]
}

export interface CanvasJuryResult {
  sessionId: string
  nodeId: string
  round: number
  composite: number
  mustFixCount: number
  passed: boolean
  reviewPath: string
}

export interface CanvasChangedNotification {
  sessionId: string
  canvasId: string
  operation: CanvasOperation
  document: CanvasDocument
}
