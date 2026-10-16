/**
 * [INPUT]: 依赖已编码 Blob、设计能力分块写入接口及最终画布导入回调。
 * [OUTPUT]: 保持原始媒体字节与画质的工程导出入画布，失败或取消时清理上传。
 * [POS]: 媒体工程自产文件传输，不调用受外部上传大小限制的 FileReader 路径。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
import { CANVAS_EXPORT_CHUNK_BYTES, MAX_CANVAS_EXPORT_BYTES } from '@monkeyai/protocol'
import { designCall } from '@/services/design'

export async function withMediaProjectExportUpload(sessionId: string, blob: Blob, format: 'mp4' | 'webm' | 'wav', signal: AbortSignal, commit: (uploadId: string) => Promise<void>): Promise<void> {
  const check = () => { if (signal.aborted) throw new DOMException('导出已取消', 'AbortError') }
  check()
  if (!blob.size || blob.size > MAX_CANVAS_EXPORT_BYTES) throw new Error('导出文件为空或超过 16 GB，请缩短工程后重试')
  const { uploadId } = await designCall<{ uploadId: string }>('canvas_export_upload', { sessionId, action: 'begin', format, bytes: blob.size })
  let committed = false
  try {
    check()
    for (let offset = 0; offset < blob.size; offset += CANVAS_EXPORT_CHUNK_BYTES) {
      const bytes = new Uint8Array(await blob.slice(offset, offset + CANVAS_EXPORT_CHUNK_BYTES).arrayBuffer())
      check()
      let binary = ''
      for (let at = 0; at < bytes.length; at += 8192) binary += String.fromCharCode(...bytes.subarray(at, at + 8192))
      await designCall('canvas_export_upload', { sessionId, action: 'append', uploadId, offset, data: btoa(binary) })
      check()
    }
    await commit(uploadId)
    committed = true
  } finally {
    if (!committed) await designCall('canvas_export_upload', { sessionId, action: 'cancel', uploadId }).catch(() => {})
  }
}
