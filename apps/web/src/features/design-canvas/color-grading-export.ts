/**
 * [INPUT]: 读取原视频、裁剪时间、调色参数与编码能力。
 * [OUTPUT]: 将调色结果编码为视频 Blob，无法完整输出时报告失败原因。
 * [POS]: 独立视频节点的下载路径，与预览共用调色参数及 GPU 渲染器。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
import type { VideoCanvasNode } from '@monkeyai/protocol'
import { ColorGradingRenderer } from './color-grading-renderer'
import { detectVideoContainer } from './media-container'
import { ColorGradingError, hasColorGrading } from './color-grading'
import { drawVideoSubtitle, subtitleVisible } from './video-subtitles'

export async function exportColorGradedVideo(blob: Blob, node: VideoCanvasNode, onProgress?: (progress: number) => void): Promise<Blob> {
  const { ALL_FORMATS, BlobSource, BufferTarget, Conversion, Input, Mp4OutputFormat, Output, QUALITY_HIGH, WebMOutputFormat } = await import('mediabunny')
  const mime = detectVideoContainer(new Uint8Array(await blob.slice(0, 12).arrayBuffer()))
  if (!mime) throw new ColorGradingError('exportType')
  const input = new Input({ source: new BlobSource(blob), formats: ALL_FORMATS })
  const target = new BufferTarget()
  const source = document.createElement('canvas'), canvas = document.createElement('canvas')
  const context = source.getContext('2d')
  if (!context) { input.dispose(); throw new ColorGradingError('exportCanvas') }
  let renderer: ColorGradingRenderer | undefined
  try {
    if (hasColorGrading(node.colorGrading)) renderer = new ColorGradingRenderer(canvas)
    if (document.fonts) await Promise.all((node.subtitles ?? []).map(subtitle => document.fonts.load(`${subtitle.fontWeight} 48px ${subtitle.fontFamily}`)))
    const videoTrack = await input.getPrimaryVideoTrack()
    if (!videoTrack) throw new ColorGradingError('exportTrack')
    const audioTrack = await input.getPrimaryAudioTrack()
    const starts = await Promise.all([videoTrack.getFirstTimestamp(), audioTrack?.getFirstTimestamp()])
    const timelineStart = Math.max(0, Math.min(...starts.filter((value): value is number => value !== undefined)))
    const conversion = await Conversion.init({
      input, output: new Output({ format: mime === 'video/webm' ? new WebMOutputFormat() : new Mp4OutputFormat(), target }),
      tracks: 'primary',
      video: {
        codec: mime === 'video/webm' ? 'vp9' : 'avc', quality: QUALITY_HIGH, forceTranscode: true,
        process: sample => {
          if (source.width !== sample.displayWidth || source.height !== sample.displayHeight) { source.width = sample.displayWidth; source.height = sample.displayHeight }
          sample.draw(context, 0, 0)
          if (renderer) {
            renderer.render(source, source.width, source.height, node.colorGrading!, sample.timestamp)
            if (!node.subtitles?.length) return canvas
            context.drawImage(canvas, 0, 0, source.width, source.height)
          }
          // Conversion 的 process 接收从成片零点计时的帧，补回裁剪起点才能匹配原片字幕时间。
          const currentMs = Math.round(sample.timestamp * 1000) + (node.trimStartMs ?? 0)
          for (const subtitle of node.subtitles ?? []) if (subtitleVisible(subtitle, currentMs)) drawVideoSubtitle(context, subtitle, source.width, source.height)
          return source
        },
      },
      trim: node.trimStartMs || node.trimEndMs !== undefined ? { start: timelineStart + (node.trimStartMs ?? 0) / 1000, ...(node.trimEndMs === undefined ? {} : { end: timelineStart + node.trimEndMs / 1000 }) } : undefined,
      showWarnings: false,
    })
    if (!conversion.isValid || conversion.discardedTracks.length) throw new ColorGradingError('exportCodec')
    conversion.onProgress = onProgress
    await conversion.execute()
    if (!target.buffer) throw new ColorGradingError('exportEmpty')
    return new Blob([target.buffer], { type: mime })
  } finally { renderer?.dispose(); input.dispose(); source.width = canvas.width = 1; source.height = canvas.height = 1 }
}
