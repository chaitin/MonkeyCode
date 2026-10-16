import { useState } from 'react'
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@monkeyai/ui/components/dialog'
import { SelectField } from '@/shared/ui/SelectField'
import type { MediaProjectVideoSettings } from './media-project-export'

export interface MediaProjectExportChoice { format: 'mp4' | 'webm' | 'wav'; settings?: MediaProjectVideoSettings }
export type MediaProjectExportDestination = 'local' | 'canvas'

export function mediaProjectExportSize(size: { width: number; height: number }, longEdge: number) {
  const scale = longEdge / Math.max(size.width, size.height)
  return { width: Math.max(2, Math.round(size.width * scale / 2) * 2), height: Math.max(2, Math.round(size.height * scale / 2) * 2) }
}

export function mediaProjectExportPresets(size: { width: number; height: number }) {
  const video = (longEdge: number, frameRate: number, bitrate: number, codec: MediaProjectVideoSettings['codec'] = 'avc'): MediaProjectExportChoice => ({
    format: codec === 'avc' ? 'mp4' : 'webm', settings: { ...mediaProjectExportSize(size, longEdge), frameRate, bitrate, codec, audioBitrate: 192_000 },
  })
  const edge = Math.max(size.width, size.height)
  return [
    { id: '720p', label: '720p 快速', description: '30fps · 文件较小', recommended: edge <= 1280, choice: video(1280, 30, 2_500_000) },
    { id: '1080p', label: '1080p 标准', description: '30fps · 平衡画质与体积', recommended: edge > 1280 && edge <= 1920, choice: video(1920, 30, 8_000_000) },
    { id: '1080p60', label: '1080p 流畅', description: '60fps · 适合运动画面', choice: video(1920, 60, 12_000_000) },
    { id: '4k', label: '4K 高画质', description: '30fps · 更清晰的画面', recommended: edge > 1920, choice: video(3840, 30, 35_000_000) },
    { id: 'webm', label: 'WebM', description: 'VP9 · 兼容网页播放', choice: video(Math.min(1920, edge), 30, 5_000_000, 'vp9') },
    { id: 'audio', label: '仅音频（WAV）', description: '无损音频', choice: { format: 'wav' } as MediaProjectExportChoice },
  ]
}

export function MediaProjectExportDialog({ destination, size, durationMs, onClose, onExport }: {
  destination: MediaProjectExportDestination
  size: { width: number; height: number }
  durationMs: number
  onClose(): void
  onExport(choice: MediaProjectExportChoice): void
}) {
  const [format, setFormat] = useState<MediaProjectExportChoice['format']>('mp4')
  const [settings, setSettings] = useState<MediaProjectVideoSettings>({ ...mediaProjectExportSize(size, Math.min(1920, Math.max(size.width, size.height))), frameRate: 30, bitrate: 8_000_000, codec: 'avc', audioBitrate: 192_000 })
  const update = (value: Partial<MediaProjectVideoSettings>) => setSettings(current => ({ ...current, ...value }))
  const valid = [settings.width, settings.height, settings.frameRate, settings.bitrate, settings.audioBitrate].every(value => Number.isFinite(value) && value > 0) && Math.max(settings.width, settings.height) <= 4096 && settings.frameRate <= 60
  const estimate = ((format === 'wav' ? 44_100 * 2 * 16 : settings.bitrate + settings.audioBitrate) * durationMs / 1000 / 8 / 1024 / 1024).toFixed(1)
  return <Dialog open onOpenChange={open => { if (!open) onClose() }}>
    <DialogContent className="media-project-export-dialog" onKeyDown={event => event.stopPropagation()}>
      <DialogHeader><DialogTitle>自定义导出到{destination === 'canvas' ? '画布' : '本地'}</DialogTitle><DialogDescription>文字、转场和画面按工程坐标逐帧合成，导出保持工程画幅比例。</DialogDescription></DialogHeader>
      <div className="media-project-export-fields">
        <label>格式<SelectField label="导出格式" value={format} options={[{ value: 'mp4', label: 'MP4' }, { value: 'webm', label: 'WebM' }, { value: 'wav', label: '仅音频（WAV）' }]} onChange={value => { setFormat(value as typeof format); update({ codec: value === 'mp4' ? 'avc' : 'vp9' }) }} /></label>
        {format !== 'wav' && <>
          <label>编码<SelectField label="导出编码" value={settings.codec} options={format === 'mp4' ? [{ value: 'avc', label: 'H.264' }] : [{ value: 'vp9', label: 'VP9' }, { value: 'vp8', label: 'VP8' }]} onChange={value => update({ codec: value as MediaProjectVideoSettings['codec'] })} /></label>
          <label>宽度<input aria-label="导出宽度" type="number" min={2} max={4096} step={2} value={settings.width} onChange={event => { const width = Number(event.target.value); update({ width, height: Math.max(2, Math.round(width * size.height / size.width / 2) * 2) }) }} /></label>
          <label>高度<input aria-label="导出高度" type="number" min={2} max={4096} step={2} value={settings.height} onChange={event => { const height = Number(event.target.value); update({ height, width: Math.max(2, Math.round(height * size.width / size.height / 2) * 2) }) }} /></label>
          <label>帧率<SelectField label="导出帧率" value={String(settings.frameRate)} options={[24, 25, 30, 50, 60].map(value => ({ value: String(value), label: `${value} fps` }))} onChange={value => update({ frameRate: Number(value) })} /></label>
          <label>视频码率（Mbps）<input aria-label="导出视频码率" type="number" min={.1} max={150} step={.5} value={settings.bitrate / 1_000_000} onChange={event => update({ bitrate: Number(event.target.value) * 1_000_000 })} /></label>
          <label>音频码率<SelectField label="导出音频码率" value={String(settings.audioBitrate)} options={[128_000, 192_000, 256_000, 320_000].map(value => ({ value: String(value), label: `${value / 1000} kbps` }))} onChange={value => update({ audioBitrate: Number(value) })} /></label>
        </>}
      </div>
      <p className="media-project-export-estimate">预计约 {estimate} MB{destination === 'canvas' && ' · 分块写入工作区，保留导出画质'}</p>
      <DialogFooter><button type="button" onClick={onClose}>取消</button><button type="button" className="is-primary" disabled={format !== 'wav' && !valid} onClick={() => onExport({ format, ...(format === 'wav' ? {} : { settings }) })}>开始导出</button></DialogFooter>
    </DialogContent>
  </Dialog>
}
