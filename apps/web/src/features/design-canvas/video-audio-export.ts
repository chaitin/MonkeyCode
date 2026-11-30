/**
 * [INPUT]: 读取带附加音轨的视频、原始字节与媒体元数据，依赖媒体工程导出器。
 * [OUTPUT]: 将视频与裁剪后的附加音轨混合为原容器格式的文件。
 * [POS]: 画布视频下载入口构造临时工程，只返回编码结果。
 * 源容器或原始尺寸无法确认时返回明确原因，保留原片。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
import { MediaExportError } from '@/shared/media-export-error'
import type { MediaProjectCanvasNode, VideoCanvasNode } from '@monkeyai/protocol'
import { appendProjectSource, projectSourceFromNode } from './media-project-sources'
import { readProjectFileMetadata } from './media-project-files'
import { detectVideoContainer } from './media-container'
import { exportMediaProjectVideo } from './media-project-export'

/** 复用工程的离线混音和逐帧导出，不修改源文件，也不往画布创建临时工程。 */
export async function exportVideoWithAudio(sessionId: string, designPath: string, node: VideoCanvasNode, original: Blob, signal = new AbortController().signal): Promise<Blob> {
  const source = projectSourceFromNode(node)
  if (!source || !node.source || node.clips?.length) throw new MediaExportError('noSource')
  const mime = detectVideoContainer(new Uint8Array(await original.slice(0, 12).arrayBuffer()))
  if (!mime) throw new MediaExportError('sourceFormat')
  const url = URL.createObjectURL(original)
  try {
    const metadata = await readProjectFileMetadata(url, 'video', signal)
    if (!metadata.width || !metadata.height) throw new MediaExportError('dimensions')
    const tracks = appendProjectSource([], { ...source, title: node.title?.trim() || node.source })
    const video = tracks[0]?.clips[0]
    if (!video || video.kind !== 'video') throw new MediaExportError('prepareTimeline')
    if (node.colorGrading) video.colorGrading = structuredClone(node.colorGrading)
    const project: MediaProjectCanvasNode = { id: node.id, type: 'media-project', projectKind: 'video', x: 0, y: 0, zIndex: 0, width: metadata.width, height: metadata.height, durationMs: source.durationMs, tracks }
    return await exportMediaProjectVideo(sessionId, designPath, project, mime === 'video/webm' ? 'webm' : 'mp4', { signal, sourceBlobs: new Map([[node.source, original]]), ...(node.watermark ? { watermark: { value: node.watermark, width: node.width, height: node.height } } : {}) })
  } finally { URL.revokeObjectURL(url) }
}
