import { agentResult, type ToolHandler } from '@monkeyai/capability-kit'
import type { Tool } from '@modelcontextprotocol/sdk/types.js'
import type { LayerProgress } from '../sessions.ts'
import { MediaService } from './media-service.ts'

// 引擎用的媒体工具（MCP 服务 monkeyai-media）：生图、编辑、白底隔离、分层、超分、矢量化。会话由请求头 X-MonkeyAI-Session-ID 给出。

export const MEDIA_MCP_TOOLS = ['media_generate_image', 'media_generate_user_prompt', 'media_edit_image', 'media_remove_background', 'media_extract_layers', 'media_upscale_image', 'media_vectorize_image'] as const

const parametersProperty = {
  type: 'object',
  description: '直接透传给当前图像模型的可选生成参数。应根据用户目标主动选择格式、背景、画质、比例、数量、参考图保真度及模型支持的其他参数；网关会明确拒绝不支持的参数，不要只把这些要求写进 prompt。size/ratio 是 quality/aspect_ratio 的兼容别名。',
  properties: {
    quality: { type: 'string', minLength: 1, description: '输出画质或分辨率档位，例如 1K、2K、4K；以当前模型能力为准。' },
    aspect_ratio: { type: 'string', minLength: 1, description: '输出宽高比，例如 1:1、16:9、3:4；以当前模型能力为准。' },
    count: { type: 'integer', minimum: 1, description: '生成数量；以当前模型上限为准。' },
    output_format: { type: 'string', minLength: 1, description: '期望输出格式，例如 png、jpeg、webp；需要透明度时应选择支持 Alpha 的格式。' },
    background: { type: 'string', minLength: 1, description: '期望背景模式，例如 transparent、opaque 或 auto；以当前模型能力为准。' },
    input_fidelity: { type: 'string', minLength: 1, description: '图生图时对参考图片的保真程度；以当前模型能力为准。' },
  },
  additionalProperties: true,
}
const sourceProperty = { type: 'string', minLength: 1, maxLength: 2_000, description: '当前工作区内的图片路径。' }
export const MEDIA_TOOLS: Tool[] = [
  { name: 'media_generate_image', description: '根据 prompt 生成图片并保存到本地工作区。返回的 source_path 用于 canvas_create_image；只有确实需要把图片嵌入 HTML Artifact 时才交给 canvas_add_artifact_asset，分层海报底图必须保持为独立图片节点。', inputSchema: { type: 'object', properties: { prompt: { type: 'string', minLength: 1, maxLength: 20_000 }, parameters: parametersProperty }, required: ['prompt'], additionalProperties: false } },
  { name: 'media_generate_user_prompt', description: '只在当前用户消息本身就是完整目标 Logo 生图提示词、没有请求前缀或旧品牌风格参考时使用。媒体服务从当前轮用户消息读取原文并逐字生图；不接受 Agent 填写 prompt，不做改写。', inputSchema: { type: 'object', properties: { parameters: parametersProperty }, additionalProperties: false } },
  { name: 'media_edit_image', description: '以工作区图片为参考执行图生图编辑，并将非破坏式结果保存为新图片。适合直接处理难以达到预期质量，或需要在保留原图意图的同时重建视觉结果的场景。', inputSchema: { type: 'object', properties: { source_path: sourceProperty, prompt: { type: 'string', minLength: 1, maxLength: 20_000 }, parameters: parametersProperty }, required: ['source_path', 'prompt'], additionalProperties: false } },
  { name: 'media_remove_background', description: '调用图像编辑模型把源图主体分离到纯白背景上，返回背景为纯白 RGB(255,255,255) 的新图片；接口不保证透明输出，透明背景需要再由代码去掉白底。应根据主体与背景能否区分判断是否适用。', inputSchema: { type: 'object', properties: { source_path: sourceProperty, prompt: { type: 'string', minLength: 1, maxLength: 2_000 }, parameters: parametersProperty }, required: ['source_path'], additionalProperties: false } },
  { name: 'media_extract_layers', description: '按照 Agent 提供的从底到顶元素清单拆分图层。通过黑白蒙版保留原图像素，输出透明 PNG，不负责识别或规划元素。', inputSchema: { type: 'object', properties: { source_path: sourceProperty, layers: { type: 'array', minItems: 1, maxItems: 10, items: { type: 'object', properties: { name: { type: 'string', minLength: 1, maxLength: 100 }, description: { type: 'string', minLength: 1, maxLength: 1_000 }, kind: { type: 'string', enum: ['background', 'object', 'text', 'effect'] }, bounds: { type: 'object', properties: { x: { type: 'number', minimum: 0, maximum: 1 }, y: { type: 'number', minimum: 0, maximum: 1 }, width: { type: 'number', exclusiveMinimum: 0, maximum: 1 }, height: { type: 'number', exclusiveMinimum: 0, maximum: 1 } }, required: ['x', 'y', 'width', 'height'], additionalProperties: false } }, required: ['name', 'description', 'kind'], additionalProperties: false } }, parameters: parametersProperty }, required: ['source_path', 'layers'], additionalProperties: false } },
  { name: 'media_upscale_image', description: '调用高保真图片模型补充纹理和边缘细节，以 2K 或 4K 输出高清新图片；保持原图内容、构图和透明轮廓。', inputSchema: { type: 'object', properties: { source_path: sourceProperty, scale: { type: 'integer', enum: [2, 4] }, prompt: { type: 'string', minLength: 1, maxLength: 2_000, description: '可选的细节增强要求；不会覆盖内容和结构保真约束。' }, parameters: parametersProperty }, required: ['source_path'], additionalProperties: false } },
  { name: 'media_vectorize_image', description: '使用本地 VTracer 将 PNG/JPEG/WebP 描摹为由真实 path 组成的 SVG，不调用媒体模型，也不会把原位图嵌入 SVG。适合把已选中的 Logo 生图方案转换为可缩放矢量稿；返回 source_path 可直接交给 canvas_create_image。', inputSchema: { type: 'object', properties: { source_path: sourceProperty, mode: { type: 'string', enum: ['color', 'binary'], description: 'color 保留有限色彩层；binary 生成黑白轮廓。默认 color。' }, detail: { type: 'string', enum: ['simple', 'balanced', 'detailed'], description: '路径复杂度；Logo 默认 balanced，细节不足时才用 detailed。' } }, required: ['source_path'], additionalProperties: false } },
]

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
}

/** 媒体工具的处理函数，挂在无会话的 MCP 服务上 */
export function mediaTools(options: MediaToolOptions): ToolHandler {
  const log = options.log ?? (() => {})
  return async (tool, args, context) => {
    const sessionId = options.session(context.headers)
    const handlers: Record<string, () => Promise<unknown>> = {
      media_generate_image: () => options.media.generate(sessionId, args),
      media_generate_user_prompt: async () => {
        if (!options.userPrompt || args.prompt !== undefined || Object.keys(args).some(key => key !== 'parameters')) throw new Error('invalid_user_prompt_generation')
        return options.media.generate(sessionId, { ...args, prompt: await options.userPrompt(sessionId) })
      },
      media_edit_image: () => options.media.edit(sessionId, args),
      media_remove_background: () => options.media.removeBackground(sessionId, args, options.progress?.(sessionId)),
      media_extract_layers: () => options.media.extractLayers(sessionId, args, options.progress?.(sessionId)),
      media_upscale_image: () => options.media.upscale(sessionId, args),
      media_vectorize_image: () => options.media.vectorize(sessionId, args),
    }
    const handler = handlers[tool]
    if (!handler) throw new Error('unknown_media_tool')
    const startedAt = Date.now()
    log(`media tool start session_id=${sessionId} tool=${tool}`)
    try {
      const result = await handler()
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

export type { ResolvedMediaModel, GeneratedMediaArtifact, GenerateImageInput, MediaMcpDeps, MediaServiceDeps, SaveMediaArtifactInput } from './types.ts'
export { MediaProviderError } from './errors.ts'
