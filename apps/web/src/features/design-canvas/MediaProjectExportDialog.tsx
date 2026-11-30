/**
 * [INPUT]: 读取项目尺寸、时长、导出目的地与窗口语言。
 * [OUTPUT]: 提供媒体导出预设、尺寸换算和自定义编码设置对话框。
 * [POS]: 工程编辑器提交编码值，界面标签和大小估算按本地语言显示。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
import { useTranslation } from 'react-i18next'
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

export function mediaProjectExportPresets(size: { width: number; height: number }, t: (key: string) => string) {
  const video = (longEdge: number, frameRate: number, bitrate: number, codec: MediaProjectVideoSettings['codec'] = 'avc'): MediaProjectExportChoice => ({
    format: codec === 'avc' ? 'mp4' : 'webm', settings: { ...mediaProjectExportSize(size, longEdge), frameRate, bitrate, codec, audioBitrate: 192_000 },
  })
  const edge = Math.max(size.width, size.height)
  return [
    { id: '720p', label: t('mediaExport.preset720'), description: '30fps · 文件较小', recommended: edge <= 1280, choice: video(1280, 30, 2_500_000) },
    { id: '1080p', label: t('mediaExport.preset1080'), description: '30fps · 平衡画质与体积', recommended: edge > 1280 && edge <= 1920, choice: video(1920, 30, 8_000_000) },
    { id: '1080p60', label: t('mediaExport.preset60'), description: '60fps · 适合运动画面', choice: video(1920, 60, 12_000_000) },
    { id: '4k', label: t('mediaExport.preset4k'), description: '30fps · 更清晰的画面', recommended: edge > 1920, choice: video(3840, 30, 35_000_000) },
    { id: 'webm', label: 'WebM', description: t('mediaExport.presetWebmHint'), choice: video(Math.min(1920, edge), 30, 5_000_000, 'vp9') },
    { id: 'audio', label: t('mediaExport.audioOnly'), description: t('mediaExport.lossless'), choice: { format: 'wav' } as MediaProjectExportChoice },
  ]
}

export function MediaProjectExportDialog({ destination, size, durationMs, onClose, onExport }: {
  destination: MediaProjectExportDestination
  size: { width: number; height: number }
  durationMs: number
  onClose(): void
  onExport(choice: MediaProjectExportChoice): void
}) {
  const { t, i18n } = useTranslation()
  const [format, setFormat] = useState<MediaProjectExportChoice['format']>('mp4')
  const [settings, setSettings] = useState<MediaProjectVideoSettings>({ ...mediaProjectExportSize(size, Math.min(1920, Math.max(size.width, size.height))), frameRate: 30, bitrate: 8_000_000, codec: 'avc', audioBitrate: 192_000 })
  const update = (value: Partial<MediaProjectVideoSettings>) => setSettings(current => ({ ...current, ...value }))
  const valid = [settings.width, settings.height, settings.frameRate, settings.bitrate, settings.audioBitrate].every(value => Number.isFinite(value) && value > 0) && Math.max(settings.width, settings.height) <= 4096 && settings.frameRate <= 60
  const estimate = ((format === 'wav' ? 44_100 * 2 * 16 : settings.bitrate + settings.audioBitrate) * durationMs / 1000 / 8 / 1024 / 1024).toLocaleString(i18n.language, { minimumFractionDigits: 1, maximumFractionDigits: 1 })
  return <Dialog open onOpenChange={open => { if (!open) onClose() }}>
    <DialogContent className="media-project-export-dialog" closeLabel={t('common.close')} onKeyDown={event => event.stopPropagation()}>
      <DialogHeader><DialogTitle>{t(destination === 'canvas' ? 'mediaExport.dialogCanvas' : 'mediaExport.dialogLocal')}</DialogTitle><DialogDescription>{t('mediaExport.composeHint')}</DialogDescription></DialogHeader>
      <div className="media-project-export-fields">
        <label>{t('mediaExport.format')}<SelectField label={t('mediaExport.formatLabel')} value={format} options={[{ value: 'mp4', label: 'MP4' }, { value: 'webm', label: 'WebM' }, { value: 'wav', label: t('mediaExport.audioOnly') }]} onChange={value => { setFormat(value as typeof format); update({ codec: value === 'mp4' ? 'avc' : 'vp9' }) }} /></label>
        {format !== 'wav' && <>
          <label>{t('mediaExport.codec')}<SelectField label={t('mediaExport.codecLabel')} value={settings.codec} options={format === 'mp4' ? [{ value: 'avc', label: 'H.264' }] : [{ value: 'vp9', label: 'VP9' }, { value: 'vp8', label: 'VP8' }]} onChange={value => update({ codec: value as MediaProjectVideoSettings['codec'] })} /></label>
          <label>{t('mediaExport.width')}<input aria-label={t('mediaExport.widthLabel')} type="number" dir="ltr" lang={i18n.language} min={2} max={4096} step={2} value={settings.width} onChange={event => { const width = Number(event.target.value); update({ width, height: Math.max(2, Math.round(width * size.height / size.width / 2) * 2) }) }} /></label>
          <label>{t('mediaExport.height')}<input aria-label={t('mediaExport.heightLabel')} type="number" dir="ltr" lang={i18n.language} min={2} max={4096} step={2} value={settings.height} onChange={event => { const height = Number(event.target.value); update({ height, width: Math.max(2, Math.round(height * size.width / size.height / 2) * 2) }) }} /></label>
          <label>{t('mediaExport.frameRate')}<SelectField label={t('mediaExport.frameRateLabel')} value={String(settings.frameRate)} options={[24, 25, 30, 50, 60].map(value => ({ value: String(value), label: t('mediaExport.fps', { rate: value.toLocaleString(i18n.language) }) }))} onChange={value => update({ frameRate: Number(value) })} /></label>
          <label>{t('mediaExport.bitrate')}<input aria-label={t('mediaExport.bitrateLabel')} type="number" dir="ltr" lang={i18n.language} min={.1} max={150} step={.5} value={settings.bitrate / 1_000_000} onChange={event => update({ bitrate: Number(event.target.value) * 1_000_000 })} /></label>
          <label>{t('mediaExport.audioBitrate')}<SelectField label={t('mediaExport.audioBitrateLabel')} value={String(settings.audioBitrate)} options={[128_000, 192_000, 256_000, 320_000].map(value => ({ value: String(value), label: t('mediaExport.kbps', { rate: (value / 1000).toLocaleString(i18n.language) }) }))} onChange={value => update({ audioBitrate: Number(value) })} /></label>
        </>}
      </div>
      <p className="media-project-export-estimate">{t(destination === 'canvas' ? 'mediaExport.estimateCanvas' : 'mediaExport.estimate', { size: estimate })}</p>
      <DialogFooter><button type="button" onClick={onClose}>{t('common.cancel')}</button><button type="button" className="is-primary" disabled={format !== 'wav' && !valid} onClick={() => onExport({ format, ...(format === 'wav' ? {} : { settings }) })}>{t('mediaExport.start')}</button></DialogFooter>
    </DialogContent>
  </Dialog>
}
