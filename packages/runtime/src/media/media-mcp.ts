import { randomUUID } from 'node:crypto'
import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http'
import type { AddressInfo } from 'node:net'
import { MediaService, type LayerProgress } from './media-service.ts'

export const MEDIA_MCP_TOOLS = ['media_generate_image', 'media_generate_user_prompt', 'media_edit_image', 'media_remove_background', 'media_extract_layers', 'media_upscale_image', 'media_vectorize_image'] as const

const parametersProperty = { type: 'object', description: '可选的画质、比例和数量参数；实际能力由后端生图模型校验。' }
const sourceProperty = { type: 'string', minLength: 1, maxLength: 2_000, description: '当前工作区内的图片路径。' }
const TOOLS = [
  { name: 'media_generate_image', description: '根据 prompt 生成图片并保存到本地工作区。返回的 source_path 用于 canvas_create_image；只有确实需要把图片嵌入 HTML Artifact 时才交给 canvas_add_artifact_asset，分层海报底图必须保持为独立图片节点。', inputSchema: { type: 'object', properties: { prompt: { type: 'string', minLength: 1, maxLength: 20_000 }, parameters: parametersProperty }, required: ['prompt'], additionalProperties: false } },
  { name: 'media_generate_user_prompt', description: '只在当前用户消息本身就是完整目标 Logo 生图提示词、没有请求前缀或旧品牌风格参考时使用。媒体服务从当前轮用户消息读取原文并逐字生图；不接受 Agent 填写 prompt，不做改写。', inputSchema: { type: 'object', properties: { parameters: parametersProperty }, additionalProperties: false } },
  { name: 'media_edit_image', description: '根据指令编辑工作区内图片，并将非破坏式结果保存为新图片。', inputSchema: { type: 'object', properties: { source_path: sourceProperty, prompt: { type: 'string', minLength: 1, maxLength: 20_000 }, parameters: parametersProperty }, required: ['source_path', 'prompt'], additionalProperties: false } },
  { name: 'media_remove_background', description: '抠出指定主体并输出带真实 Alpha 通道的透明 PNG。主体边缘和原图 RGB 会尽量保留。', inputSchema: { type: 'object', properties: { source_path: sourceProperty, prompt: { type: 'string', minLength: 1, maxLength: 2_000 }, parameters: parametersProperty }, required: ['source_path'], additionalProperties: false } },
  { name: 'media_extract_layers', description: '按照 Agent 提供的从底到顶元素清单拆分图层。通过黑白蒙版保留原图像素，输出透明 PNG，不负责识别或规划元素。', inputSchema: { type: 'object', properties: { source_path: sourceProperty, layers: { type: 'array', minItems: 1, maxItems: 10, items: { type: 'object', properties: { name: { type: 'string', minLength: 1, maxLength: 100 }, description: { type: 'string', minLength: 1, maxLength: 1_000 }, kind: { type: 'string', enum: ['background', 'object', 'text', 'effect'] }, bounds: { type: 'object', properties: { x: { type: 'number', minimum: 0, maximum: 1 }, y: { type: 'number', minimum: 0, maximum: 1 }, width: { type: 'number', exclusiveMinimum: 0, maximum: 1 }, height: { type: 'number', exclusiveMinimum: 0, maximum: 1 } }, required: ['x', 'y', 'width', 'height'], additionalProperties: false } }, required: ['name', 'description', 'kind'], additionalProperties: false } }, parameters: parametersProperty }, required: ['source_path', 'layers'], additionalProperties: false } },
  { name: 'media_upscale_image', description: '调用高保真图片模型补充纹理和边缘细节，以 2K 或 4K 输出高清新图片；保持原图内容、构图和透明轮廓。', inputSchema: { type: 'object', properties: { source_path: sourceProperty, scale: { type: 'integer', enum: [2, 4] }, prompt: { type: 'string', minLength: 1, maxLength: 2_000, description: '可选的细节增强要求；不会覆盖内容和结构保真约束。' }, parameters: parametersProperty }, required: ['source_path'], additionalProperties: false } },
  { name: 'media_vectorize_image', description: '使用本地 VTracer 将 PNG/JPEG/WebP 描摹为由真实 path 组成的 SVG，不调用媒体模型，也不会把原位图嵌入 SVG。适合把已选中的 Logo 生图方案转换为可缩放矢量稿；返回 source_path 可直接交给 canvas_create_image。', inputSchema: { type: 'object', properties: { source_path: sourceProperty, mode: { type: 'string', enum: ['color', 'binary'], description: 'color 保留有限色彩层；binary 生成黑白轮廓。默认 color。' }, detail: { type: 'string', enum: ['simple', 'balanced', 'detailed'], description: '路径复杂度；Logo 默认 balanced，细节不足时才用 detailed。' } }, required: ['source_path'], additionalProperties: false } },
] as const

type RpcRequest = { jsonrpc?: unknown; id?: unknown; method?: unknown; params?: unknown }
type MediaScope = { sessionId: string; onProgress?: (progress: LayerProgress) => void }
const record = (value: unknown): value is Record<string, unknown> => typeof value === 'object' && value !== null && !Array.isArray(value)

/** Local MCP transport adapter. Media behavior lives in MediaService. */
export class MediaMcpServer {
  private readonly media: MediaService
  private readonly userPrompt?: (sessionId: string) => string
  private readonly log: (line: string) => void
  private readonly scopes = new Map<string, MediaScope>()
  private readonly tokens = new Map<string, string>()
  private server: Server | null = null
  private starting: Promise<void> | null = null

  constructor(media: MediaService, userPrompt?: (sessionId: string) => string, log: (line: string) => void = () => {}) { this.media = media; this.userPrompt = userPrompt; this.log = log }

  async configuration(sessionId: string): Promise<{ name: string; transport: 'streamable-http'; url: string; enabled: true; tool_filter: { whitelist: string[] } }> {
    await this.start()
    const token = this.tokens.get(sessionId) ?? randomUUID()
    this.tokens.set(sessionId, token)
    this.scopes.set(token, { sessionId })
    const address = this.server!.address() as AddressInfo
    return { name: 'monkeyai-media', transport: 'streamable-http', url: `http://127.0.0.1:${address.port}/mcp/${token}`, enabled: true, tool_filter: { whitelist: [...MEDIA_MCP_TOOLS] } }
  }

  async operationConfiguration(sessionId: string, onProgress: (progress: LayerProgress) => void): Promise<{ config: { name: string; transport: 'streamable-http'; url: string; enabled: true; tool_filter: { whitelist: string[] } }; release: () => void }> {
    await this.start()
    const token = randomUUID()
    this.scopes.set(token, { sessionId, onProgress })
    const address = this.server!.address() as AddressInfo
    return {
      config: { name: 'monkeyai-media', transport: 'streamable-http', url: `http://127.0.0.1:${address.port}/mcp/${token}`, enabled: true, tool_filter: { whitelist: ['media_extract_layers'] } },
      release: () => { this.scopes.delete(token) },
    }
  }

  release(sessionId: string): void { const token = this.tokens.get(sessionId); if (token) { this.tokens.delete(sessionId); this.scopes.delete(token) } }
  async close(): Promise<void> { const server = this.server; this.server = null; this.starting = null; this.scopes.clear(); this.tokens.clear(); if (server) await new Promise<void>((resolve, reject) => server.close(error => error ? reject(error) : resolve())) }

  private start(): Promise<void> {
    if (this.server) return Promise.resolve()
    if (this.starting) return this.starting
    const server = createServer((request, response) => void this.handle(request, response))
    this.starting = new Promise<void>((resolve, reject) => { server.once('error', reject); server.listen(0, '127.0.0.1', () => { server.off('error', reject); this.server = server; resolve() }) }).finally(() => { this.starting = null })
    return this.starting
  }

  private async handle(request: IncomingMessage, response: ServerResponse): Promise<void> {
    const token = request.url?.match(/^\/mcp\/([a-f0-9-]+)$/)?.[1]
    const scope = token ? this.scopes.get(token) : undefined
    if (!scope) return this.json(response, 404, { error: 'not_found' })
    const { sessionId } = scope
    if (request.method === 'DELETE') { response.writeHead(204).end(); return }
    if (request.method !== 'POST') { response.writeHead(405).end(); return }
    try {
      const rpc = JSON.parse(await this.body(request)) as RpcRequest
      if (!record(rpc) || rpc.jsonrpc !== '2.0' || typeof rpc.method !== 'string') return this.rpcError(response, rpc?.id, -32600, 'Invalid Request')
      if (rpc.method === 'notifications/initialized') { response.writeHead(204).end(); return }
      if (rpc.method === 'initialize') return this.rpcResult(response, rpc.id, { protocolVersion: '2025-03-26', capabilities: { tools: { listChanged: false } }, serverInfo: { name: 'monkeyai-media', version: '0.1.0' } })
      if (rpc.method === 'tools/list') return this.rpcResult(response, rpc.id, { tools: TOOLS })
      if (rpc.method !== 'tools/call' || !record(rpc.params) || typeof rpc.params.name !== 'string') return this.rpcError(response, rpc.id, -32601, 'Method not found')
      const args = record(rpc.params.arguments) ? rpc.params.arguments : {}
      try {
        const handlers: Record<string, () => Promise<unknown>> = {
          media_generate_image: () => this.media.generate(sessionId, args),
          media_generate_user_prompt: () => {
            if (!this.userPrompt || args.prompt !== undefined || Object.keys(args).some(key => key !== 'parameters')) throw new Error('invalid_user_prompt_generation')
            return this.media.generate(sessionId, { ...args, prompt: this.userPrompt(sessionId) })
          },
          media_edit_image: () => this.media.edit(sessionId, args),
          media_remove_background: () => this.media.removeBackground(sessionId, args),
          media_extract_layers: () => this.media.extractLayers(sessionId, args, scope.onProgress),
          media_upscale_image: () => this.media.upscale(sessionId, args),
          media_vectorize_image: () => this.media.vectorize(sessionId, args),
        }
        const tool = rpc.params.name
        const handler = handlers[tool]
        if (!handler) return this.rpcError(response, rpc.id, -32601, 'Method not found')
        const startedAt = Date.now()
        this.log(`media tool start session_id=${sessionId} tool=${tool}`)
        try {
          const result = await handler()
          const summary = record(result) ? ` source_path=${typeof result.source_path === 'string' ? result.source_path : '-'} bytes=${typeof result.bytes === 'number' ? result.bytes : '-'}` : ''
          this.log(`media tool complete session_id=${sessionId} tool=${tool} duration_ms=${Date.now() - startedAt}${summary}`)
          return this.rpcResult(response, rpc.id, { content: [{ type: 'text', text: JSON.stringify(result) }], structuredContent: result })
        } catch (error) {
          const reason = error instanceof Error ? error.message.replace(/[\r\n]+/g, ' ') : 'media_operation_failed'
          this.log(`media tool failed session_id=${sessionId} tool=${tool} duration_ms=${Date.now() - startedAt} error=${reason}`)
          throw error
        }
      } catch (error) { return this.rpcResult(response, rpc.id, { content: [{ type: 'text', text: error instanceof Error ? error.message : 'media_operation_failed' }], isError: true }) }
    } catch { return this.rpcError(response, null, -32700, 'Parse error') }
  }

  private async body(request: IncomingMessage): Promise<string> { const chunks: Buffer[] = []; let size = 0; for await (const chunk of request) { const data = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk); size += data.length; if (size > 1024 * 1024) throw new Error('request_too_large'); chunks.push(data) } return Buffer.concat(chunks).toString('utf8') }
  private rpcResult(response: ServerResponse, id: unknown, result: unknown): void { this.json(response, 200, { jsonrpc: '2.0', id: id ?? null, result }) }
  private rpcError(response: ServerResponse, id: unknown, code: number, message: string): void { this.json(response, 200, { jsonrpc: '2.0', id: id ?? null, error: { code, message } }) }
  private json(response: ServerResponse, status: number, value: unknown): void { const body = JSON.stringify(value); response.writeHead(status, { 'content-type': 'application/json', 'content-length': Buffer.byteLength(body) }).end(body) }
}

export type { ResolvedMediaModel, GeneratedMediaArtifact, GenerateImageInput, MediaMcpDeps, MediaServiceDeps, SaveMediaArtifactInput } from './types.ts'
export { MediaProviderError, generateAgnesImage } from './agnes.ts'
export { generateGrokImage } from './grok.ts'
