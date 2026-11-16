/**
 * [INPUT]: 依赖已鉴权 HTTP 请求、上传凭证、有界二进制块及画布服务。
 * [OUTPUT]: 原字节追加媒体上传并返回确认偏移；非法请求不写入，内部错误不泄露路径。
 * [POS]: 设计界面的二进制数据通道，与 MCP 共用本机鉴权，不进入工具或通知连接。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
import { canvasCommandContext } from './command-context.ts'
import { RequestError } from '@agentclientprotocol/sdk'
import { CANVAS_EXPORT_CHUNK_BYTES, CANVAS_UPLOAD_ID_HEADER, CANVAS_UPLOAD_OFFSET_HEADER, CAPABILITY_SESSION_HEADER } from '@monkeyai/protocol'
import type { IncomingMessage, ServerResponse } from 'node:http'
import type { DesignCanvasService } from './service.ts'

export function canvasMediaUpload(canvas: DesignCanvasService) {
  return {
    maxBodyBytes: CANVAS_EXPORT_CHUNK_BYTES,
    async handle(req: IncomingMessage, res: ServerResponse, body: Buffer): Promise<void> {
      const sessionId = req.headers[CAPABILITY_SESSION_HEADER.toLowerCase()]
      const uploadId = req.headers[CANVAS_UPLOAD_ID_HEADER.toLowerCase()]
      const offset = req.headers[CANVAS_UPLOAD_OFFSET_HEADER.toLowerCase()]
      try {
        if (typeof sessionId !== 'string' || !sessionId || sessionId.length > 256 || typeof uploadId !== 'string' || !uploadId || uploadId.length > 128 || typeof offset !== 'string' || !/^(0|[1-9][0-9]*)$/.test(offset)) throw RequestError.invalidParams()
        const observer = req.headers['x-monkeyai-observer']
        const result = await canvasCommandContext.run({ operationId: '', sessionId, ...(typeof observer === 'string' ? { observer } : {}) }, () => canvas.appendUploadBytes(sessionId, uploadId, Number(offset), body))
        res.writeHead(200, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' }).end(JSON.stringify(result))
      } catch (error) {
        const invalid = error instanceof RequestError && error.code === -32602
        res.writeHead(invalid ? 400 : 500, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' }).end(JSON.stringify({ error: invalid ? 'invalid_canvas_export_upload' : 'canvas_media_upload_failed' }))
      }
    },
  }
}
