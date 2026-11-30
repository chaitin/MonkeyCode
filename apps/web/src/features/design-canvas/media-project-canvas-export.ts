/**
 * [INPUT]: 依赖媒体 Blob、既有远程上传槽位、本机设计二进制接口及最终画布导入回调。
 * [OUTPUT]: 校验目标工具后申请上传槽位，保持原始媒体字节与画质的分块导入，区分本地导入与工程导出预算，失败或取消时清理上传。
 * [POS]: 音视频共享原字节分块传输，文件内容不经 Base64 或 JSON 编解码。
 * 空文件、导入大小和画布写入大小使用各自的失败原因。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
import { CANVAS_EXPORT_CHUNK_BYTES, MAX_CANVAS_EXPORT_BYTES, DESIGN_IMPORT_BYTES_MAX, type CanvasMediaUploadFormat } from '@monkeyai/protocol'
import { MediaExportError } from '@/shared/media-export-error'
import { designCall, designUploadChunk, uploadRemoteDesignMedia } from '@/services/design'

export function withCanvasMediaFile<T>(tool: string, sessionId: string, file: Blob, mime: string, signal: AbortSignal, commit: (uploadId: string) => Promise<T>): Promise<T> {
  const formats: Record<string, CanvasMediaUploadFormat> = { 'video/mp4': 'mp4', 'video/webm': 'webm', 'audio/wav': 'wav', 'audio/mpeg': 'mp3', 'audio/mp4': 'm4a' }
  const format = formats[mime]
  if (!format) throw new MediaExportError('mediaFormat')
  return withMediaProjectExportUpload(sessionId, file, format, signal, commit, tool)
}

export async function withMediaProjectExportUpload<T>(sessionId: string, blob: Blob, format: CanvasMediaUploadFormat, signal: AbortSignal, commit: (uploadId: string) => Promise<T>, importTool?: string): Promise<T> {
  const check = () => { if (signal.aborted) throw new DOMException('导出已取消', 'AbortError') }
  check()
  if (!blob.size) throw new MediaExportError('emptyFile')
  if (blob.size > MAX_CANVAS_EXPORT_BYTES) throw new MediaExportError('outputSize', { gib: MAX_CANVAS_EXPORT_BYTES / 1024 ** 3 })
  if (importTool && blob.size > DESIGN_IMPORT_BYTES_MAX) throw new MediaExportError('importSize', { mib: DESIGN_IMPORT_BYTES_MAX / 1024 ** 2 })
  const upload = await uploadRemoteDesignMedia(sessionId, blob, format, importTool ? 'design-import' : 'design-export', signal, importTool)
  if (upload) {
    let unknown = false
    try { check(); return await commit(upload.uploadId) }
    catch (error) { unknown = error instanceof Error && /^(outcome_unknown|operation_pending|device_target_changed)$/.test(error.message); throw error }
    finally { if (!unknown) await upload.dispose() }
  }
  const { uploadId } = await designCall<{ uploadId: string }>('canvas_export_upload', { sessionId, action: 'begin', format, bytes: blob.size, ...(importTool ? { purpose: 'import' } : {}) })
  let committed = false, unknown = false
  try {
    check()
    for (let offset = 0; offset < blob.size; offset += CANVAS_EXPORT_CHUNK_BYTES) {
      check()
      await designUploadChunk(sessionId, uploadId, offset, blob.slice(offset, offset + CANVAS_EXPORT_CHUNK_BYTES), signal)
      check()
    }
    const result = await commit(uploadId)
    committed = true
    return result
  } catch (error) {
    unknown = error instanceof Error && /^(outcome_unknown|operation_pending)$/.test(error.message)
    throw error
  } finally {
    if (!committed && !unknown) await designCall('canvas_export_upload', { sessionId, action: 'cancel', uploadId }).catch(() => {})
  }
}
