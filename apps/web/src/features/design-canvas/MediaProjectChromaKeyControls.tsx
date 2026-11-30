/**
 * [INPUT]: 读取媒体片段、预设 RGB、界面词表与片段更新入口。
 * [OUTPUT]: 提供启用色键、选择颜色和编辑色键参数的控件。
 * [POS]: 效果检查器的抠像设置，修改当前图片或视频片段的 chromaKey。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
import { useTranslation } from 'react-i18next'
import { MediaProjectEffectRange } from './MediaProjectEffectRange'
import { ColorField } from '@/shared/ui/ColorField'
import type { MediaProjectChromaKey, MediaProjectClip, MediaProjectMediaClip } from '@monkeyai/protocol'
import { DEFAULT_MEDIA_PROJECT_CHROMA_KEY, MEDIA_PROJECT_KEY_COLORS, mediaProjectKeyColor, mediaProjectKeyHex } from './media-project-chroma-key'

export function MediaProjectChromaKeyControls({ clip, disabled, onChange }: { clip: MediaProjectMediaClip; disabled: boolean; onChange(update: (clip: MediaProjectClip) => MediaProjectClip): void }) {
  const { t } = useTranslation()
  const label = (key: string) => t('mediaInspector.fx.chroma.' + key)
  const settings = clip.chromaKey ?? DEFAULT_MEDIA_PROJECT_CHROMA_KEY
  const change = (patch: Partial<MediaProjectChromaKey>) => onChange(current => current.kind !== 'image' && current.kind !== 'video' ? current : { ...current, chromaKey: { ...DEFAULT_MEDIA_PROJECT_CHROMA_KEY, ...current.chromaKey, ...patch } })
  return <>
    <button type="button" className="media-project-effects-action is-muted" disabled={disabled} aria-pressed={settings.enabled} aria-label={label(settings.enabled ? 'disable' : 'enable')} onClick={() => change({ enabled: !settings.enabled })}>{label(settings.enabled ? 'disable' : 'enable')}</button>
    {settings.enabled ? <>
      <div className="media-project-adjust-color"><span>{label('color')}</span><ColorField label={label('picker')} value={mediaProjectKeyHex(settings.keyColor)} disabled={disabled} onChange={value => change({ keyColor: mediaProjectKeyColor(value) })} /></div>
      <div className="media-project-adjust-align" role="group" aria-label={label('presets')}>
        {MEDIA_PROJECT_KEY_COLORS.map(({ id, keyColor }) => <button key={id} type="button" disabled={disabled} aria-label={t('mediaInspector.fx.chroma.use', { color: label(id) })}
          aria-pressed={Math.abs(settings.keyColor.r - keyColor.r) < .1 && Math.abs(settings.keyColor.g - keyColor.g) < .1 && Math.abs(settings.keyColor.b - keyColor.b) < .1}
          onClick={() => change({ keyColor: { ...keyColor } })}>{label(id)}</button>)}
      </div>
      {(['tolerance', 'edgeSoftness', 'spillSuppression'] as const).map(key => <MediaProjectEffectRange key={key} label={label(key)} value={settings[key]} min={0} max={1} disabled={disabled} onChange={value => change({ [key]: value })} />)}
      <button type="button" className="media-project-effects-action is-muted" disabled={disabled} onClick={() => change({ ...DEFAULT_MEDIA_PROJECT_CHROMA_KEY, keyColor: { ...DEFAULT_MEDIA_PROJECT_CHROMA_KEY.keyColor }, enabled: true })}>{label('reset')}</button>
      <p className="media-project-adjust-empty">{label('enabledHint')}</p>
    </> : <p className="media-project-adjust-empty">{label('disabledHint')}</p>}
  </>
}
