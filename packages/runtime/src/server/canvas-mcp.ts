import { randomInt, randomUUID } from 'node:crypto'
import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http'
import type { AddressInfo } from 'node:net'
import { DESIGN_CANVAS_TOOLS, type CanvasCompositeMode, type CanvasDocument, type CanvasOperation, type ImageCanvasNode } from '@monkeyai/protocol'
import type { EngineMcpServer } from '../engines/types.ts'
import { DesignCanvasService } from './design-canvas.ts'
import { loadDesignCatalogDetail, loadLogoCatalogPool, searchDesignCatalogTemplates, type CatalogGet } from './design-catalog.ts'

interface RpcRequest { jsonrpc: '2.0'; id?: string | number | null; method: string; params?: unknown }
type Changed = (sessionId: string, operation: CanvasOperation, document: CanvasDocument) => void
type Capture = (sessionId: string, nodeId: string, includeNodeIds?: string[], compositeMode?: CanvasCompositeMode) => Promise<{ document: CanvasDocument; operation: CanvasOperation; previewPath: string; outputPath?: string; compositeNode?: ImageCanvasNode }>
type JuryChanged = (sessionId: string, result: Record<string, unknown>) => void

const record = (value: unknown): value is Record<string, unknown> => typeof value === 'object' && value !== null && !Array.isArray(value)
const optionalNumber = (value: unknown, fallback?: number) => value === undefined ? fallback : typeof value === 'number' && Number.isFinite(value) ? value : NaN
const optionalString = (value: unknown) => value === undefined ? undefined : typeof value === 'string' ? value : null
const optionalBoolean = (value: unknown) => value === undefined ? undefined : typeof value === 'boolean' ? value : null

const TOOLS = [
  { name: 'canvas_get_document', description: '读取当前设计会话的画布文档和全部节点。', inputSchema: { type: 'object', properties: {}, additionalProperties: false } },
  { name: 'canvas_get_selection', description: '读取用户当前选择的节点标识和节点内容；精修任务必须先调用。', inputSchema: { type: 'object', properties: {}, additionalProperties: false } },
  { name: 'canvas_create_html', description: '在画布创建 HTML 节点并返回 Agent 可写的 artifact_path。写完 index.html 后必须调用 canvas_commit_html。海报文字覆盖层应设置 pass_through=true，让底图节点可直接拖动。PPTX 的每一页都必须传 slide_index，从 1 开始，与最终 .pptx 页序一致，封面是 1。', inputSchema: { type: 'object', properties: { title: { type: 'string' }, x: { type: 'number' }, y: { type: 'number' }, width: { type: 'number', exclusiveMinimum: 0 }, height: { type: 'number', exclusiveMinimum: 0 }, pass_through: { type: 'boolean' }, slide_index: { type: 'integer', minimum: 1, description: 'PPTX 页序。slide_deck 必填且唯一；其他设计类型不要传。' } }, additionalProperties: false } },
  { name: 'canvas_add_artifact_asset', description: '把工作区内已有图片安全复制到指定 HTML Artifact，并返回可直接写入 HTML/CSS 的相对路径。', inputSchema: { type: 'object', properties: { node_id: { type: 'string' }, source_path: { type: 'string' } }, required: ['node_id', 'source_path'], additionalProperties: false } },
  { name: 'canvas_commit_html', description: '验证 HTML 节点的 index.html 并提交到画布。', inputSchema: { type: 'object', properties: { node_id: { type: 'string' } }, required: ['node_id'], additionalProperties: false } },
  { name: 'canvas_prepare_pptx', description: '依据当前设计画布中按 slide_index 排序的 HTML 页面生成可编辑 PPTX 导出清单，返回 manifest_path 和页数；只适用于 slide_deck。', inputSchema: { type: 'object', properties: {}, additionalProperties: false } },
  { name: 'canvas_capture_preview', description: '使用真实隔离 Renderer 截取节点。网页原型和 PPTX 只传 node_id。include_node_ids 只用于海报分层合成，会创建标题为「合成海报」的独立图片节点；prototype 与 slide_deck 会话传入 include_node_ids 会被拒绝。layout_mode=current 保留当前坐标、旋转、翻转、裁剪和透明度；layout_mode=align 以图片容器为基准自动精确重叠。', inputSchema: { type: 'object', properties: { node_id: { type: 'string' }, include_node_ids: { type: 'array', maxItems: 31, items: { type: 'string' } }, layout_mode: { type: 'string', enum: ['current', 'align'] } }, required: ['node_id'], additionalProperties: false } },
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
  { name: 'canvas_create_image', description: '仅把工作区内已有图片导入画布并创建图片节点；本工具不生成图片且不接受 prompt。需要生图时先调用 media_generate_image，再把其 source_path 原样传入。', inputSchema: { type: 'object', properties: { source_path: { type: 'string', description: '工作区内已有图片路径，通常来自 media_generate_image 的 source_path。' }, title: { type: 'string' }, x: { type: 'number' }, y: { type: 'number' }, width: { type: 'number', exclusiveMinimum: 0 }, height: { type: 'number', exclusiveMinimum: 0 } }, required: ['source_path'], additionalProperties: false } },
  { name: 'canvas_create_layer_group', description: '把 media_extract_layers 的成功结果原子导入为对齐的图片图层组。', inputSchema: { type: 'object', properties: { layers: { type: 'array', minItems: 1, maxItems: 32, items: { type: 'object', properties: { source_path: { type: 'string' }, title: { type: 'string' }, kind: { type: 'string', enum: ['background', 'object', 'text', 'effect'] } }, required: ['source_path', 'title'], additionalProperties: false } }, replace_node_id: { type: 'string' }, x: { type: 'number' }, y: { type: 'number' }, width: { type: 'number', exclusiveMinimum: 0 }, height: { type: 'number', exclusiveMinimum: 0 } }, required: ['layers'], additionalProperties: false } },
  {
    name: 'canvas_update_node',
    description: '通过 Canvas Operation 移动、缩放、更新或重排节点；参数必须放在 operation 内。仅合成预览时不要调用本工具。',
    inputSchema: {
      type: 'object',
      properties: {
        operation: {
          oneOf: [
            { type: 'object', properties: { type: { const: 'node.move' }, nodeId: { type: 'string' }, x: { type: 'number' }, y: { type: 'number' } }, required: ['type', 'nodeId', 'x', 'y'], additionalProperties: false },
            { type: 'object', properties: { type: { const: 'node.resize' }, nodeId: { type: 'string' }, width: { type: 'number', exclusiveMinimum: 0 }, height: { type: 'number', exclusiveMinimum: 0 } }, required: ['type', 'nodeId', 'width', 'height'], additionalProperties: false },
            { type: 'object', properties: { type: { const: 'node.reorder' }, nodeId: { type: 'string' }, zIndex: { type: 'number' } }, required: ['type', 'nodeId', 'zIndex'], additionalProperties: false },
            { type: 'object', properties: { type: { const: 'node.update' }, nodeId: { type: 'string' }, patch: { type: 'object' } }, required: ['type', 'nodeId', 'patch'], additionalProperties: false },
          ],
        },
      },
      required: ['operation'],
      additionalProperties: false,
    },
  },
  { name: 'canvas_delete_node', description: '从画布删除一个未锁定节点。', inputSchema: { type: 'object', properties: { node_id: { type: 'string' } }, required: ['node_id'], additionalProperties: false } },
  { name: 'design_catalog_search', description: '搜索与首页相同的 OhMyInspire 公开图片模版目录（Logo 搜索 query=logo）；返回简要列表和模版 ID，完整提示词须再调用 design_catalog_detail。', inputSchema: { type: 'object', properties: { query: { type: 'string', maxLength: 100, description: '搜索词，默认 logo。' }, page: { type: 'integer', minimum: 1, maximum: 100, description: '分页页码，默认 1，每页 20 项。' } }, additionalProperties: false } },
  { name: 'design_catalog_detail', description: '使用 design_catalog_search 返回的模版 ID 读取同一公开目录的模版详情，包括完整 examplePrompt 和可用预览图。', inputSchema: { type: 'object', properties: { id: { type: 'string', minLength: 1, maxLength: 200 } }, required: ['id'], additionalProperties: false } },
  { name: 'design_catalog_logo_batch', description: '从 OhMyInspire 的 Logo 二级分类免费池随机取得四个本设计会话未使用的模版及完整提示词，把效果图安全保存到本工作区并返回可用 Read 读取的 previewSourcePath（无图或获取失败则明确 previewStatus）；无需语义搜索。换批再次调用并传入此前使用过的 exclude_ids，以便会话重连后仍不重复。少于四个时返回 exhausted=true，改走六方向 fallback。', inputSchema: { type: 'object', properties: { exclude_ids: { type: 'array', maxItems: 100, items: { type: 'string', maxLength: 200 } } }, additionalProperties: false } },
] as const

export class CanvasMcpServer {
  private readonly service: DesignCanvasService
  private readonly changed: Changed
  private readonly capture: Capture
  private readonly juryChanged: JuryChanged
  private readonly catalogGet?: CatalogGet
  private readonly usedLogoTemplates = new Map<string, Set<string>>()
  private readonly logoBatchPending = new Map<string, Promise<void>>()
  private readonly scopes = new Map<string, string>()
  private readonly tokens = new Map<string, string>()
  private server: Server | null = null
  private starting: Promise<void> | null = null

  constructor(service: DesignCanvasService, changed: Changed, capture: Capture, juryChanged: JuryChanged, catalogGet?: CatalogGet) {
    this.service = service
    this.changed = changed
    this.capture = capture
    this.juryChanged = juryChanged
    this.catalogGet = catalogGet
  }

  async configuration(sessionId: string, whitelist: readonly string[] = DESIGN_CANVAS_TOOLS): Promise<EngineMcpServer> {
    await this.start()
    const token = this.tokens.get(sessionId) ?? randomUUID()
    this.scopes.set(token, sessionId)
    this.tokens.set(sessionId, token)
    const address = this.server!.address() as AddressInfo
    return {
      name: 'monkeyai-canvas',
      transport: 'streamable-http',
      url: `http://127.0.0.1:${address.port}/mcp/${token}`,
      enabled: true,
      tool_filter: { whitelist: [...whitelist] },
    }
  }

  release(sessionId: string): void {
    const token = this.tokens.get(sessionId)
    if (!token) return
    this.tokens.delete(sessionId)
    this.scopes.delete(token)
    this.usedLogoTemplates.delete(sessionId)
  }

  async close(): Promise<void> {
    const server = this.server
    this.server = null
    this.starting = null
    this.scopes.clear()
    this.tokens.clear()
    this.usedLogoTemplates.clear()
    this.logoBatchPending.clear()
    if (!server) return
    await new Promise<void>((resolve, reject) => server.close(error => error ? reject(error) : resolve()))
  }

  private start(): Promise<void> {
    if (this.server) return Promise.resolve()
    if (this.starting) return this.starting
    const server = createServer((request, response) => void this.handle(request, response))
    this.starting = new Promise<void>((resolve, reject) => {
      server.once('error', reject)
      server.listen(0, '127.0.0.1', () => {
        server.off('error', reject)
        this.server = server
        resolve()
      })
    }).finally(() => { this.starting = null })
    return this.starting!
  }

  private async handle(request: IncomingMessage, response: ServerResponse): Promise<void> {
    const token = request.url?.match(/^\/mcp\/([a-f0-9-]+)$/)?.[1]
    const sessionId = token ? this.scopes.get(token) : undefined
    if (!sessionId) return this.json(response, 404, { error: 'not_found' })
    if (request.method === 'DELETE') { response.writeHead(204).end(); return }
    if (request.method !== 'POST') { response.writeHead(405).end(); return }
    try {
      const body = await this.body(request)
      const rpc = JSON.parse(body) as RpcRequest
      if (!record(rpc) || rpc.jsonrpc !== '2.0' || typeof rpc.method !== 'string') return this.rpcError(response, rpc?.id, -32600, 'Invalid Request')
      if (rpc.method === 'notifications/initialized') { response.writeHead(204).end(); return }
      if (rpc.method === 'initialize') return this.rpcResult(response, rpc.id, { protocolVersion: '2025-03-26', capabilities: { tools: { listChanged: false } }, serverInfo: { name: 'monkeyai-canvas', version: '0.1.0' } })
      if (rpc.method === 'tools/list') return this.rpcResult(response, rpc.id, { tools: TOOLS })
      if (rpc.method !== 'tools/call' || !record(rpc.params) || typeof rpc.params.name !== 'string') return this.rpcError(response, rpc.id, -32601, 'Method not found')
      const args = record(rpc.params.arguments) ? rpc.params.arguments : {}
      try {
        const result = await this.call(sessionId, rpc.params.name, args)
        return this.rpcResult(response, rpc.id, { content: [{ type: 'text', text: JSON.stringify(result) }], structuredContent: result })
      } catch (error) {
        return this.rpcResult(response, rpc.id, { content: [{ type: 'text', text: (error as Error).message }], isError: true })
      }
    } catch (error) {
      return this.rpcError(response, null, -32700, (error as Error).message)
    }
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

  private async call(sessionId: string, name: string, args: Record<string, unknown>): Promise<Record<string, unknown>> {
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
      return { template: await loadDesignCatalogDetail(args.id, this.catalogGet) }
    }
    if (name === 'canvas_get_document') {
      const result = await this.service.get(sessionId)
      return { document: result.document }
    }
    if (name === 'canvas_get_selection') {
      const result = await this.service.getSelection(sessionId)
      return { selection: result.selection, nodes: result.nodes }
    }
    if (name === 'canvas_create_html') {
      const title = optionalString(args.title), x = optionalNumber(args.x), y = optionalNumber(args.y), width = optionalNumber(args.width), height = optionalNumber(args.height), passThrough = optionalBoolean(args.pass_through)
      const slideIndex = args.slide_index
      if (title === null || passThrough === null || [x, y, width, height].some(value => Number.isNaN(value)) || (slideIndex !== undefined && (typeof slideIndex !== 'number' || !Number.isSafeInteger(slideIndex) || slideIndex < 1))) throw new Error('invalid_canvas_create_html')
      const result = await this.service.createHtml(sessionId, { title, x, y, width, height, passThrough, slideIndex })
      this.changed(sessionId, result.operation, result.document)
      return { node: result.node, artifact_path: result.artifactPath, document: result.document }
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
      if (typeof sourcePath !== 'string' || title === null || [x, y, width, height].some(value => Number.isNaN(value))) throw new Error('invalid_canvas_create_image')
      const result = await this.service.createImage(sessionId, { sourcePath, title, x, y, width, height })
      this.changed(sessionId, result.operation, result.document)
      return { node: result.node, document: result.document }
    }
    if (name === 'canvas_create_layer_group') {
      if (!Array.isArray(args.layers)) throw new Error('invalid_canvas_layer_group')
      const layers = args.layers.map(layer => {
        if (!record(layer) || typeof layer.source_path !== 'string' || typeof layer.title !== 'string' || (layer.kind !== undefined && !['background', 'object', 'text', 'effect'].includes(String(layer.kind)))) throw new Error('invalid_canvas_layer_group')
        return { sourcePath: layer.source_path, title: layer.title, ...(layer.kind ? { kind: layer.kind as 'background' | 'object' | 'text' | 'effect' } : {}) }
      })
      const x = optionalNumber(args.x), y = optionalNumber(args.y), width = optionalNumber(args.width), height = optionalNumber(args.height)
      if (args.replace_node_id !== undefined && typeof args.replace_node_id !== 'string') throw new Error('invalid_canvas_layer_group')
      const replaceNodeId = args.replace_node_id as string | undefined
      if ([x, y, width, height].some(value => Number.isNaN(value))) throw new Error('invalid_canvas_layer_group')
      const result = await this.service.createLayerGroup(sessionId, { layers, x, y, width, height, replaceNodeId })
      this.changed(sessionId, result.operation, result.document)
      return { group_id: result.groupId, nodes: result.nodes, document: result.document }
    }
    if (name === 'canvas_prepare_pptx') {
      const result = await this.service.preparePptx(sessionId)
      return { manifest_path: result.manifestPath, slide_count: result.slideCount }
    }
    if (name === 'canvas_commit_html') {
      if (typeof args.node_id !== 'string') throw new Error('invalid_canvas_node_id')
      const result = await this.service.commitHtml(sessionId, args.node_id)
      this.changed(sessionId, result.operation, result.document)
      return { node_id: args.node_id, document: result.document }
    }
    if (name === 'canvas_update_node') {
      if (!record(args.operation) || args.operation.type === 'node.create' || args.operation.type === 'node.delete' || args.operation.type === 'node.batch') throw new Error('invalid_canvas_operation')
      if (typeof args.operation.nodeId !== 'string') throw new Error('invalid_canvas_operation')
      const result = await this.service.apply(sessionId, args.operation)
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

  private body(request: IncomingMessage): Promise<string> {
    return new Promise((resolve, reject) => {
      const chunks: Buffer[] = []
      let size = 0
      request.on('data', (chunk: Buffer) => {
        size += chunk.length
        if (size > 1024 * 1024) { reject(new Error('request_too_large')); request.destroy(); return }
        chunks.push(chunk)
      })
      request.on('end', () => resolve(Buffer.concat(chunks).toString('utf8')))
      request.on('error', reject)
    })
  }

  private rpcResult(response: ServerResponse, id: RpcRequest['id'], result: unknown): void {
    this.json(response, 200, { jsonrpc: '2.0', id: id ?? null, result })
  }

  private rpcError(response: ServerResponse, id: RpcRequest['id'], code: number, message: string): void {
    this.json(response, 200, { jsonrpc: '2.0', id: id ?? null, error: { code, message } })
  }

  private json(response: ServerResponse, status: number, value: unknown): void {
    response.writeHead(status, { 'Content-Type': 'application/json' })
    response.end(JSON.stringify(value))
  }
}
