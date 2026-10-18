/**
 * [INPUT]: 依赖媒体服务、会话身份和 MCP 调用的取消及进度上下文。
 * [OUTPUT]: 提供引擎媒体工具定义与逐调用执行入口。
 * [POS]: 引擎 MCP 到媒体业务的边界；取消信号随调用传递，不复用其他调用的状态。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
import { agentResult, type ToolHandler } from '@monkeyai/capability-kit'
import type { Tool } from '@modelcontextprotocol/sdk/types.js'
import type { LayerProgress } from '../sessions.ts'
import { MediaService } from './media-service.ts'

// 引擎用的媒体工具（MCP 服务 monkeyai-media）：图片与视频生成、编辑、色键消除背景、分层、超分、矢量化。会话由请求头 X-MonkeyAI-Session-ID 给出。

export const MEDIA_MCP_TOOLS = ['media_generate_image', 'media_generate_video', 'media_generate_user_prompt', 'media_edit_image', 'media_remove_background', 'media_extract_layers', 'media_upscale_image', 'media_vectorize_image'] as const

const parametersProperty = {
  type: 'object',
  description: '图片网关支持的可选参数。省略参数时使用当前模型配置的默认值；显式填写的画质和比例必须属于当前模型公布的选项。',
  properties: {
    quality: { type: 'string', enum: ['1K', '2K', '4K'], description: '平台统一画质档位；具体像素由当前模型映射。' },
    aspect_ratio: { type: 'string', pattern: '^[1-9][0-9]*:[1-9][0-9]*$', description: '当前模型公布的宽高比，例如 1:1、16:9、3:4。' },
    count: { type: 'integer', enum: [1], description: '本工具一次返回一张图片，只支持 1。' },
  },
  additionalProperties: false,
}
const sourceProperty = { type: 'string', minLength: 1, maxLength: 2_000, description: '当前工作区内的图片路径。' }
const videoParametersProperty = {
  type: 'object',
  description: '视频网关支持的可选参数；必须符合当前视频模型与 mode 公布的能力。',
  properties: {
    resolution: { type: 'string', enum: ['480p', '720p', '1080p', '768P', '2K'] },
    aspect_ratio: { type: 'string', enum: ['adaptive', '21:9', '16:9', '4:3', '1:1', '3:4', '9:16'] },
    duration_seconds: { type: 'integer', minimum: 1, maximum: 15 },
  },
  additionalProperties: false,
}
const videoReferencesProperty = {
  type: 'array',
  minItems: 1,
  maxItems: 9,
  items: {
    type: 'object',
    properties: {
      role: { type: 'string', enum: ['first_frame', 'last_frame', 'reference_image'] },
      source_path: sourceProperty,
    },
    required: ['role', 'source_path'],
    additionalProperties: false,
  },
}
export const MEDIA_TOOLS: Tool[] = [
  { name: 'media_generate_image', description: '根据 prompt 生成图片并保存到本地工作区。返回的 source_path 用于 canvas_create_image；只有确实需要把图片嵌入 HTML Artifact 时才交给 canvas_add_artifact_asset，分层海报底图必须保持为独立图片节点。', inputSchema: { type: 'object', properties: { prompt: { type: 'string', minLength: 1, maxLength: 20_000 }, parameters: parametersProperty }, required: ['prompt'], additionalProperties: false } },
  { name: 'media_generate_video', description: '通过指定或默认视频模型生成视频并保存到本地工作区。model 使用模型目录中的视频模型 ID。mode 为 text_to_video 时不要传 references；image_to_video 传一个 first_frame；last_frame_to_video 传一个 last_frame；first_last_to_video 各传一个 first_frame 和 last_frame；reference_image_to_video 传 1–9 个 reference_image。返回 source_path、尺寸、时长与任务 ID。', inputSchema: { type: 'object', properties: { model: { type: 'string', minLength: 1, maxLength: 200, description: '模型目录中的视频模型 ID；省略时使用默认视频模型。' }, prompt: { type: 'string', minLength: 1, maxLength: 2_000 }, mode: { type: 'string', enum: ['text_to_video', 'image_to_video', 'last_frame_to_video', 'first_last_to_video', 'reference_image_to_video'] }, references: videoReferencesProperty, parameters: videoParametersProperty }, required: ['prompt', 'mode'], additionalProperties: false } },
  { name: 'media_generate_user_prompt', description: '只在当前用户消息本身就是完整目标 Logo 生图提示词、没有请求前缀或旧品牌风格参考时使用。媒体服务从当前轮用户消息读取原文并逐字生图；不接受 Agent 填写 prompt，不做改写。', inputSchema: { type: 'object', properties: { parameters: parametersProperty }, additionalProperties: false } },
  { name: 'media_edit_image', description: '以工作区图片为参考执行图生图编辑，并将非破坏式结果保存为新图片。适合直接处理难以达到预期质量，或需要在保留原图意图的同时重建视觉结果的场景。', inputSchema: { type: 'object', properties: { source_path: sourceProperty, prompt: { type: 'string', minLength: 1, maxLength: 20_000 }, parameters: parametersProperty }, required: ['source_path', 'prompt'], additionalProperties: false } },
  { name: 'media_remove_background', description: '把源图主体抠成透明 PNG。已有透明通道或规则纯色背景会在本地快速处理；复杂背景以及指定 prompt 主体时，图像模型会先生成纯色色键，再由本地代码生成透明通道。', inputSchema: { type: 'object', properties: { source_path: sourceProperty, prompt: { type: 'string', minLength: 1, maxLength: 2_000 }, parameters: parametersProperty }, required: ['source_path'], additionalProperties: false } },
  { name: 'media_extract_layers', description: '按照 Agent 提供的从底到顶元素清单拆分图层。通过黑白蒙版保留原图像素，输出透明 PNG，不负责识别或规划元素。', inputSchema: { type: 'object', properties: { source_path: sourceProperty, layers: { type: 'array', minItems: 1, maxItems: 10, items: { type: 'object', properties: { name: { type: 'string', minLength: 1, maxLength: 100 }, description: { type: 'string', minLength: 1, maxLength: 1_000 }, kind: { type: 'string', enum: ['background', 'object', 'text', 'effect'] }, bounds: { type: 'object', properties: { x: { type: 'number', minimum: 0, maximum: 1 }, y: { type: 'number', minimum: 0, maximum: 1 }, width: { type: 'number', exclusiveMinimum: 0, maximum: 1 }, height: { type: 'number', exclusiveMinimum: 0, maximum: 1 } }, required: ['x', 'y', 'width', 'height'], additionalProperties: false } }, required: ['name', 'description', 'kind'], additionalProperties: false } }, parameters: parametersProperty }, required: ['source_path', 'layers'], additionalProperties: false } },
  { name: 'media_upscale_image', description: '调用高保真图片模型补充纹理和边缘细节，以 2K 或 4K 输出高清新图片；保持原图内容、构图和透明轮廓。', inputSchema: { type: 'object', properties: { source_path: sourceProperty, scale: { type: 'integer', enum: [2, 4] }, prompt: { type: 'string', minLength: 1, maxLength: 2_000, description: '可选的细节增强要求；不会覆盖内容和结构保真约束。' }, parameters: parametersProperty }, required: ['source_path'], additionalProperties: false } },
  { name: 'media_vectorize_image', description: '使用本地 VTracer 将 PNG/JPEG/WebP 描摹为由真实 path 组成的 SVG，不调用媒体模型，也不会把原位图嵌入 SVG。适合把已选中的 Logo 生图方案转换为可缩放矢量稿；返回 source_path 可直接交给 canvas_create_image。', inputSchema: { type: 'object', properties: { source_path: sourceProperty, mode: { type: 'string', enum: ['color', 'binary'], description: 'color 保留有限色彩层；binary 生成黑白轮廓。默认 color。' }, detail: { type: 'string', enum: ['simple', 'balanced', 'detailed'], description: '路径复杂度；Logo 默认 balanced，细节不足时才用 detailed。' } }, required: ['source_path'], additionalProperties: false } },
]

for (const tool of MEDIA_TOOLS) {
  tool.inputSchema.properties = { ...tool.inputSchema.properties, anchor_node_id: { type: 'string', minLength: 1, maxLength: 200, description: '本次结果要填充的画布容器 ID；操作现有容器时必须填写，与后续 canvas_create_image/video 的 anchor_node_id 保持一致。仅作为参考的容器不要填写。' } }
  tool.description += ' 操作现有画布容器时传 anchor_node_id，任务期间只保护该容器，不锁定整个画布。'
}

const record = (value: unknown): value is Record<string, unknown> => typeof value === 'object' && value !== null && !Array.isArray(value)

export interface MediaToolOptions {
  media: MediaService
  /** 请求属于哪个会话；没有会话头时抛错 */
  session(headers: Record<string, unknown>): string
  /** 当前轮用户消息的原文（media_generate_user_prompt 逐字生图用） */
  userPrompt?(sessionId: string): Promise<string>
  /** 分层 Agent 的会话：进度交给发起分层的界面调用 */
  progress?(sessionId: string): LayerProgress | undefined
  log?(line: string): void
  canvasTarget?(sessionId: string, nodeId: string, kind: 'image' | 'video', work: () => Promise<unknown>): Promise<unknown>
}

/** 媒体工具的处理函数，挂在无会话的 MCP 服务上 */
export function mediaTools(options: MediaToolOptions): ToolHandler {
  const log = options.log ?? (() => {})
  return async (tool, args, context) => {
    const sessionId = options.session(context.headers)
    const media = options.media.withSignal(context.signal)
    const handlers: Record<string, () => Promise<unknown>> = {
      media_generate_image: () => media.generate(sessionId, args),
      media_generate_video: () => media.generateVideo(sessionId, args, (status, elapsedMs) => { void context.progress(elapsedMs, undefined, status) }),
      media_generate_user_prompt: async () => {
        if (!options.userPrompt || args.prompt !== undefined || Object.keys(args).some(key => key !== 'parameters' && key !== 'anchor_node_id')) throw new Error('invalid_user_prompt_generation')
        return media.generate(sessionId, { ...args, prompt: await options.userPrompt(sessionId) })
      },
      media_edit_image: () => media.edit(sessionId, args),
      media_remove_background: () => media.removeBackground(sessionId, args, options.progress?.(sessionId)),
      media_extract_layers: () => media.extractLayers(sessionId, args, options.progress?.(sessionId)),
      media_upscale_image: () => media.upscale(sessionId, args),
      media_vectorize_image: () => media.vectorize(sessionId, args),
    }
    const handler = handlers[tool]
    if (!handler) throw new Error('unknown_media_tool')
    const startedAt = Date.now()
    log(`media tool start session_id=${sessionId} tool=${tool}`)
    try {
      const anchor = args.anchor_node_id
      if (anchor !== undefined && (typeof anchor !== 'string' || !anchor.trim() || !options.canvasTarget)) throw new Error('invalid_canvas_anchor')
      const result = typeof anchor === 'string'
        ? await options.canvasTarget!(sessionId, anchor, tool === 'media_generate_video' ? 'video' : 'image', handler)
        : await handler()
      context.signal.throwIfAborted()
      if (!record(result)) throw new Error('media_result_invalid')
      log(`media tool complete session_id=${sessionId} tool=${tool} duration_ms=${Date.now() - startedAt} source_path=${typeof result.source_path === 'string' ? result.source_path : '-'} bytes=${typeof result.bytes === 'number' ? result.bytes : '-'}`)
      return agentResult(result)
    } catch (error) {
      const reason = error instanceof Error ? error.message.replace(/[\r\n]+/g, ' ') : 'media_operation_failed'
      log(`media tool failed session_id=${sessionId} tool=${tool} duration_ms=${Date.now() - startedAt} error=${reason}`)
      return { content: [{ type: 'text', text: error instanceof Error ? error.message : 'media_operation_failed' }], isError: true }
    }
  }
}

export type { ResolvedMediaModel, ResolvedVideoModel, GeneratedMediaArtifact, GenerateImageInput, GenerateVideoInput, MediaMcpDeps, MediaServiceDeps, SaveMediaArtifactInput } from './types.ts'
export { MediaProviderError } from './errors.ts'
