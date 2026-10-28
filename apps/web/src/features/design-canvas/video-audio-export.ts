import type { MediaProjectCanvasNode, VideoCanvasNode } from '@monkeyai/protocol'
import { appendProjectSource, projectSourceFromNode } from './media-project-sources'
import { readProjectFileMetadata } from './media-project-files'
import { detectVideoContainer } from './media-container'
import { exportMediaProjectVideo } from './media-project-export'

/** 复用工程的离线混音和逐帧导出，不修改源文件，也不往画布创建临时工程。 */
export async function exportVideoWithAudio(sessionId: string, designPath: string, node: VideoCanvasNode, original: Blob, signal = new AbortController().signal): Promise<Blob> {
  const source = projectSourceFromNode(node)
  if (!source || !node.source || node.clips?.length) throw new Error('视频没有可导出的内容')
  const mime = detectVideoContainer(new Uint8Array(await original.slice(0, 12).arrayBuffer()))
  if (!mime) throw new Error('视频导出仅支持 MP4 或 WebM')
  const url = URL.createObjectURL(original)
  try {
    const metadata = await readProjectFileMetadata(url, 'video', signal)
    if (!metadata.width || !metadata.height) throw new Error('无法读取原视频尺寸，未导出缩小的视频')
    const tracks = appendProjectSource([], source)
    const video = tracks[0]?.clips[0]
    if (!video || video.kind !== 'video') throw new Error('无法准备视频音轨')
    if (node.colorGrading) video.colorGrading = structuredClone(node.colorGrading)
    const project: MediaProjectCanvasNode = { id: node.id, type: 'media-project', projectKind: 'video', x: 0, y: 0, zIndex: 0, width: metadata.width, height: metadata.height, durationMs: source.durationMs, tracks }
    return await exportMediaProjectVideo(sessionId, designPath, project, mime === 'video/webm' ? 'webm' : 'mp4', { signal, sourceBlobs: new Map([[node.source, original]]), ...(node.watermark ? { watermark: { value: node.watermark, width: node.width, height: node.height } } : {}) })
  } finally { URL.revokeObjectURL(url) }
}
