import { ColorField } from '@/shared/ui/ColorField'
import type { MediaProjectChromaKey, MediaProjectClip, MediaProjectMediaClip } from '@monkeyai/protocol'
import { DEFAULT_MEDIA_PROJECT_CHROMA_KEY, MEDIA_PROJECT_KEY_COLORS, mediaProjectKeyColor, mediaProjectKeyHex } from './media-project-chroma-key'

export function MediaProjectChromaKeyControls({ clip, disabled, onChange }: { clip: MediaProjectMediaClip; disabled: boolean; onChange(update: (clip: MediaProjectClip) => MediaProjectClip): void }) {
  const settings = clip.chromaKey ?? DEFAULT_MEDIA_PROJECT_CHROMA_KEY
  const change = (patch: Partial<MediaProjectChromaKey>) => onChange(current => current.kind !== 'image' && current.kind !== 'video' ? current : { ...current, chromaKey: { ...DEFAULT_MEDIA_PROJECT_CHROMA_KEY, ...current.chromaKey, ...patch } })
  return <>
    <button type="button" className="media-project-effects-action is-muted" disabled={disabled} aria-label={settings.enabled ? '停用色键' : '启用色键'} aria-pressed={settings.enabled} onClick={() => change({ enabled: !settings.enabled })}>{settings.enabled ? '停用色键' : '启用色键'}</button>
    {settings.enabled ? <>
      <div className="media-project-adjust-color"><span>键色</span><ColorField label="色键颜色" value={mediaProjectKeyHex(settings.keyColor)} disabled={disabled} onChange={value => change({ keyColor: mediaProjectKeyColor(value) })} /></div>
      <div className="media-project-adjust-align" role="group" aria-label="色键预设">{MEDIA_PROJECT_KEY_COLORS.map(preset => <button key={preset.label} type="button" disabled={disabled} aria-label={`色键${preset.label}`} aria-pressed={Math.abs(settings.keyColor.r - preset.keyColor.r) < .1 && Math.abs(settings.keyColor.g - preset.keyColor.g) < .1 && Math.abs(settings.keyColor.b - preset.keyColor.b) < .1} onClick={() => change({ keyColor: { ...preset.keyColor } })}>{preset.label}</button>)}</div>
      {([{ key: 'tolerance', label: '色键容差' }, { key: 'edgeSoftness', label: '边缘柔和度' }, { key: 'spillSuppression', label: '溢色抑制' }] as const).map(({ key, label }) => <label key={key} className="media-project-pip-range"><span><span>{label}</span><output>{settings[key].toFixed(2)}</output></span><input type="range" aria-label={label} min={0} max={1} step={.01} value={settings[key]} disabled={disabled} onChange={event => change({ [key]: Number(event.target.value) })} /></label>)}
      <button type="button" className="media-project-effects-action is-muted" disabled={disabled} onClick={() => change({ ...DEFAULT_MEDIA_PROJECT_CHROMA_KEY, keyColor: { ...DEFAULT_MEDIA_PROJECT_CHROMA_KEY.keyColor }, enabled: true })}>恢复色键默认值</button>
      <p className="media-project-adjust-empty">将背景画面放在下方轨道，透过抠除的颜色显示。</p>
    </> : <p className="media-project-adjust-empty">启用后移除指定颜色，原素材不变。</p>}
  </>
}
