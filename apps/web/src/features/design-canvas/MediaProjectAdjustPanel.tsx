/**
 * [INPUT]: 读取当前媒体片段、轨道状态、工程尺寸与界面词表。
 * [OUTPUT]: 提供片段变换、混合、样式、声音和效果设置。
 * [POS]: 以协议值写入草稿；片段坐标和混合模式独立于显示语言。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
import { useTranslation } from 'react-i18next'
import { isMacPlatform } from './canvas-shortcuts'
import { useEffect, useMemo, useRef, useState, type ReactNode } from 'react'
import { SelectField } from '@/shared/ui/SelectField'
import { ColorField, ColorFieldChangeContext } from '@/shared/ui/ColorField'
import { MEDIA_PROJECT_EFFECT_PARAMETERS, type MediaProjectClip, type MediaProjectEffect, type MediaProjectEffectParameter, type MediaProjectMediaClip, type MediaProjectTextClip, type MediaProjectTrack, type MediaProjectTransform } from '@monkeyai/protocol'
import { MEDIA_PROJECT_EFFECTS, MEDIA_PROJECT_EFFECT_DEFAULT_INTENSITY, setMediaProjectEffectIntensity, setMediaProjectEffectParameter, toggleMediaProjectEffect } from './media-project-effects'
import { COLOR_GROUPS, DEFAULT_COLOR_GRADING, LUT_PRESET_KEYS, LUT_PRESETS, matchingLutPreset, presetLut } from './color-grading'
import { DEFAULT_MEDIA_PROJECT_TRANSFORM, mediaProjectAlignment } from './media-project-adjustments'
import { mediaProjectFontIssue, type MediaProjectFontError, MEDIA_PROJECT_FONT_ACCEPT, MEDIA_PROJECT_FONT_GROUPS, MEDIA_PROJECT_FONTS_CHANGED, loadMediaProjectFontCatalog, mediaProjectCustomFonts, prepareMediaProjectFont, restoreMediaProjectFonts, uploadMediaProjectFont } from './media-project-fonts'
import { MediaProjectIcon } from './MediaProjectVisuals'
import { MediaProjectSpeedPanel, type MediaProjectSpeedProps } from './MediaProjectSpeedPanel'
import { MediaProjectInspectorEffects } from './MediaProjectInspectorEffects'
import { MEDIA_PROJECT_BLEND_OPTIONS } from './media-project-blending'

interface MediaProjectAdjustPanelProps {
  clip?: MediaProjectClip
  track?: MediaProjectTrack
  disabled?: boolean
  onChange: (change: (clip: MediaProjectClip) => MediaProjectClip) => void
  onBeginChange?(): void
  onEndChange?(): void
  currentMs?: number
  getCurrentMs?(): number
  hasLinkedAudio?: boolean
  projectSize?: { width: number; height: number }
  sourceSize?: { width: number; height: number }
  onCrop?(clip: MediaProjectMediaClip): void
  onSpeedChange?: MediaProjectSpeedProps['onSpeedChange']
}

type AdjustTab = 'transform' | 'color' | 'effects' | 'audio' | 'style' | 'speed'
const tabIcons = { transform: 'move', color: 'palette', effects: 'sparkles', audio: 'volume', style: 'text', speed: 'speed' } as const

const gestureKeys = new Set(['ArrowLeft', 'ArrowRight', 'ArrowUp', 'ArrowDown', 'Home', 'End', 'PageUp', 'PageDown'])

export function mediaProjectAdjustTabs(clip: MediaProjectClip, track?: MediaProjectTrack): AdjustTab[] {
  if (clip.kind === 'audio') return ['audio']
  if (clip.kind === 'text') return track?.kind === 'subtitle' ? ['style'] : ['transform', 'style']
  return clip.kind === 'video' ? ['transform', 'color', 'effects', 'audio', 'speed'] : ['transform', 'color', 'effects', 'speed']
}

function Section({ title, children, onReset, resetLabel, disabled }: { title: string; resetLabel?: string; children: ReactNode; onReset?(): void; disabled?: boolean }) {
  const { t } = useTranslation()
  return <section className="media-project-adjust-section"><div className="media-project-adjust-section-title"><h4>{title}</h4>{onReset && <button type="button" disabled={disabled} aria-label={resetLabel ?? t('mediaInspector.resetNamed', { name: title })} title={resetLabel} onClick={onReset}>{t('mediaInspector.reset')}</button>}</div>{children}</section>
}

function BlendControls({ clip, disabled, onChange }: { clip: MediaProjectClip; disabled: boolean; onChange: MediaProjectAdjustPanelProps['onChange'] }) {
  const { t } = useTranslation()
  const update = (patch: Pick<MediaProjectClip, 'blendMode' | 'blendOpacity'>) => onChange(current => {
    if (current.kind === 'audio') return current
    const { blendMode, blendOpacity, ...rest } = current
    // 与 Provider 文字回显的字段顺序一致，不能因 JSON 键序变化误清保存后的撤销历史。
    return { ...rest, blendMode: patch.blendMode ?? blendMode ?? 'normal', blendOpacity: patch.blendOpacity ?? blendOpacity ?? 100 }
  })
  return <Section title={t('mediaInspector.blending')}><div className="media-project-adjust-lut"><span>{t('mediaInspector.blendMode')}</span><SelectField label={t('mediaInspector.blendMode')} value={clip.blendMode ?? 'normal'} options={MEDIA_PROJECT_BLEND_OPTIONS.map(({ value }) => ({ value, label: t('mediaInspector.blend.' + value) }))} menuClassName="media-project-adjust-select-menu" disabled={disabled} onChange={value => { const option = MEDIA_PROJECT_BLEND_OPTIONS.find(item => item.value === value); if (option) update({ blendMode: option.value }) }} /></div><RangeField label={t('mediaInspector.blendOpacity')} value={clip.blendOpacity ?? 100} min={0} max={100} unit="%" disabled={disabled} onChange={blendOpacity => update({ blendOpacity })} /><p className="media-project-adjust-empty">{t('mediaInspector.blendHint')}</p></Section>
}

function RangeField({ label, value, min, max, step = 1, unit = '', slider = true, disabled, onChange }: { label: string; value: number; min: number; max: number; step?: number; unit?: string; slider?: boolean; disabled: boolean; onChange: (value: number) => void }) {
  const { t } = useTranslation()
  return <label className="media-project-adjust-range"><span><span>{label}</span><span className="media-project-adjust-number"><input aria-label={t('mediaInspector.number', { name: label })} type="number" min={min} max={max} step={step} value={Number(value.toFixed(2))} disabled={disabled} onChange={event => { if (event.target.value !== '' && Number.isFinite(event.target.valueAsNumber)) onChange(Math.max(min, Math.min(max, event.target.valueAsNumber))) }} /><span>{unit}</span></span></span>{slider && <input aria-label={label} type="range" min={min} max={max} step={step} value={value} disabled={disabled} onChange={event => onChange(Number(event.target.value))} />}</label>
}

function ColorAlphaField({ label, value, disabled, onChange }: { label: string; value: string; disabled: boolean; onChange(value: string): void }) {
  return <div className="media-project-adjust-color"><span>{label}</span><ColorField label={label} value={value} alpha disabled={disabled} onChange={onChange} /></div>
}

function EffectRow({ effect, disabled, onChange, onParameter, onEnabled, onReset, onRemove }: { effect: MediaProjectEffect; disabled: boolean; onChange(value: number): void; onParameter(key: MediaProjectEffectParameter, value: number): void; onEnabled(): void; onReset(): void; onRemove(): void }) {
  const { t } = useTranslation()
  const name = t('mediaInspector.fx.names.' + effect.kind)
  const parameter = (key: string) => t('mediaInspector.fx.param', { name, parameter: t('mediaInspector.fx.params.' + key) })
  const enabled = effect.enabled !== false
  return <div className={`media-project-adjust-effect${enabled ? '' : ' is-disabled'}`}>
    <div className="media-project-adjust-effect-heading"><span>{name}</span><div><button type="button" aria-label={t(enabled ? 'mediaInspector.fx.disable' : 'mediaInspector.fx.enable', { name })} aria-pressed={enabled} disabled={disabled} onClick={onEnabled}>{t(enabled ? 'mediaInspector.fx.on' : 'mediaInspector.fx.off')}</button><button type="button" aria-label={t('mediaInspector.resetNamed', { name })} disabled={disabled} onClick={onReset}>{t('mediaInspector.reset')}</button><button type="button" aria-label={t('mediaInspector.fx.remove', { name })} disabled={disabled} onClick={onRemove}>{t('mediaInspector.fx.removeButton')}</button></div></div>
    <RangeField label={parameter('intensity')} value={effect.intensity * 100} min={0} max={100} unit="%" disabled={disabled || !enabled} onChange={value => onChange(value / 100)} />
    {Object.entries(MEDIA_PROJECT_EFFECT_PARAMETERS[effect.kind]).map(([key, definition]) => <RangeField key={key} label={parameter(effect.kind === 'glow' && key === 'amount' ? 'light' : key)} value={effect.params?.[key as MediaProjectEffectParameter] ?? definition.default} min={definition.min} max={definition.max} step={definition.step} unit={definition.unit} disabled={disabled || !enabled} onChange={value => onParameter(key as MediaProjectEffectParameter, value)} />)}
  </div>
}

function MediaAdjust({ clip, tab, disabled, projectSize, sourceSize, onCrop, onChange }: { clip: MediaProjectMediaClip; tab: AdjustTab; disabled: boolean; projectSize: { width: number; height: number }; sourceSize?: { width: number; height: number }; onCrop?: MediaProjectAdjustPanelProps['onCrop']; onChange: MediaProjectAdjustPanelProps['onChange'] }) {
  const { t, i18n } = useTranslation()
  const percent = (value: number) => value.toLocaleString(i18n.language, { style: 'percent' })
  const selectedPreset = useMemo(() => matchingLutPreset(clip.colorGrading?.lut), [clip.colorGrading?.lut])
  const transform = clip.transform ?? DEFAULT_MEDIA_PROJECT_TRANSFORM
  const changeTransform = (patch: Partial<MediaProjectTransform>) => onChange(current => current.kind === 'text' || current.kind === 'audio' ? current : { ...current, transform: { ...DEFAULT_MEDIA_PROJECT_TRANSFORM, ...current.transform, ...patch } })
  if (tab === 'audio') {
    const keyed = Boolean(clip.volumeKeyframes?.length)
    return <Section title={t('mediaInspector.audio')} resetLabel={keyed ? t('mediaInspector.resetVolume') : undefined} onReset={() => onChange(current => { if (current.kind === 'text') return current; const next = { ...current, volume: 1 }; delete next.volumeKeyframes; return next })} disabled={disabled}><RangeField label={t('mediaInspector.volume')} value={(clip.volume ?? 1) * 100} min={0} max={100} unit="%" disabled={disabled || keyed} onChange={value => onChange(current => current.kind === 'text' ? current : { ...current, volume: value / 100 })} />{clip.kind === 'audio' && <p className="media-project-adjust-empty">{keyed ? t('mediaInspector.volumeKeyed') : t('mediaInspector.addPoint', { modifier: isMacPlatform() ? '⌘' : 'Ctrl' })}{' '}{t('mediaInspector.movePoint')}</p>}</Section>
  }
  if (tab === 'transform') return <><Section title={t('mediaInspector.transform')} onReset={() => onChange(current => current.kind === 'text' || current.kind === 'audio' ? current : { ...current, transform: { ...DEFAULT_MEDIA_PROJECT_TRANSFORM } })} disabled={disabled}>
    <RangeField label={t('mediaInspector.x')} value={(transform.x - .5) * projectSize.width} min={-1920} max={1920} unit="px" disabled={disabled} onChange={value => changeTransform({ x: .5 + value / projectSize.width })} />
    <RangeField label={t('mediaInspector.y')} value={(transform.y - .5) * projectSize.height} min={-1080} max={1080} unit="px" disabled={disabled} onChange={value => changeTransform({ y: .5 + value / projectSize.height })} />
    <RangeField label={t('mediaInspector.scaleX')} value={transform.scaleX * 100} min={0} max={300} unit="%" disabled={disabled} onChange={value => changeTransform({ scaleX: value / 100 })} />
    <RangeField label={t('mediaInspector.scaleY')} value={transform.scaleY * 100} min={0} max={300} unit="%" disabled={disabled} onChange={value => changeTransform({ scaleY: value / 100 })} />
    <RangeField label={t('mediaInspector.rotation')} value={transform.rotation} min={-180} max={180} unit="°" disabled={disabled} onChange={value => changeTransform({ rotation: value })} />
    <RangeField label={t('mediaInspector.opacity')} value={transform.opacity * 100} min={0} max={100} unit="%" disabled={disabled} onChange={value => changeTransform({ opacity: value / 100 })} />
    <RangeField label={t('mediaInspector.radius')} value={transform.borderRadius ?? 0} min={0} max={200} unit="px" disabled={disabled} onChange={value => changeTransform({ borderRadius: value })} />
    <div className="media-project-adjust-align" role="group" aria-label={t('mediaInspector.fitMode')}><span>{t('mediaInspector.fitMode')}</span>{(['contain', 'cover', 'stretch'] as const).map(mode => <button key={mode} type="button" aria-pressed={transform.fitMode === mode} disabled={disabled} onClick={() => changeTransform({ fitMode: mode })}>{mode === 'contain' ? t('mediaInspector.contain') : mode === 'cover' ? t('mediaInspector.cover') : t('mediaInspector.stretch')}</button>)}</div>
  </Section>{onCrop && <Section title={t('mediaInspector.crop')}><button type="button" className="media-project-crop-start" disabled={disabled} onClick={() => onCrop(clip)}>{transform.crop ? t('mediaInspector.editCrop') : t('mediaInspector.startCrop')}</button>{transform.crop && <><p className="media-project-adjust-empty">{t('mediaInspector.cropSize', { width: percent(transform.crop.width), height: percent(transform.crop.height) })}<br />{t('mediaInspector.cropPosition', { x: percent(transform.crop.x), y: percent(transform.crop.y) })}</p><button type="button" disabled={disabled} onClick={() => changeTransform({ crop: undefined })}>{t('mediaInspector.resetCrop')}</button></>}</Section>}<Section title={t('mediaInspector.align')}><div className="media-project-adjust-align" role="group" aria-label={t('mediaInspector.alignHorizontal')}><span>{t('mediaInspector.horizontal')}</span>{([{ value: 'left', label: t('mediaInspector.left') }, { value: 'center-x', label: t('mediaInspector.centerX') }, { value: 'right', label: t('mediaInspector.right') }] as const).map(item => <button key={item.value} type="button" disabled={disabled} onClick={() => changeTransform(mediaProjectAlignment(transform, sourceSize ?? projectSize, projectSize, item.value))}>{item.label}</button>)}</div><div className="media-project-adjust-align" role="group" aria-label={t('mediaInspector.alignVertical')}><span>{t('mediaInspector.vertical')}</span>{([{ value: 'top', label: t('mediaInspector.top') }, { value: 'center-y', label: t('mediaInspector.centerY') }, { value: 'bottom', label: t('mediaInspector.bottom') }] as const).map(item => <button key={item.value} type="button" disabled={disabled} onClick={() => changeTransform(mediaProjectAlignment(transform, sourceSize ?? projectSize, projectSize, item.value))}>{item.label}</button>)}</div><button type="button" disabled={disabled} onClick={() => changeTransform({ x: .5, y: .5 })}>{t('mediaInspector.centerCanvas')}</button></Section></>
  if (tab === 'color') {
    const grading = clip.colorGrading ?? DEFAULT_COLOR_GRADING
    return <><Section title={t('grading.ui.title')} onReset={() => onChange(current => current.kind === 'text' || current.kind === 'audio' ? current : { ...current, colorGrading: { ...DEFAULT_COLOR_GRADING } })} disabled={disabled}><p className="media-project-adjust-empty">{t('grading.ui.liveHint')}</p><div className="media-project-adjust-lut"><span>{t('grading.ui.presets')}</span><SelectField label={t('grading.ui.presetLabel')} disabled={disabled} value={selectedPreset ?? (grading.lut ? 'imported' : '')} menuClassName="media-project-adjust-select-menu" options={[{ value: '', label: t('grading.ui.none') }, ...(grading.lut && !selectedPreset ? [{ value: 'imported', label: grading.lut.name }] : []), ...LUT_PRESETS.map(name => ({ value: name, label: t('grading.presets.' + LUT_PRESET_KEYS[name]) }))]} onChange={name => { const lut = name === 'imported' || name === selectedPreset ? grading.lut : presetLut(name); onChange(current => { if (current.kind === 'text' || current.kind === 'audio') return current; const next = { ...DEFAULT_COLOR_GRADING, ...current.colorGrading }; delete next.lut; return { ...current, colorGrading: lut ? { ...next, lut, lutIntensity: 100 } : next } }) }} /></div>{grading.lut && <RangeField label={t('grading.ui.presetIntensity')} value={grading.lutIntensity} min={0} max={100} unit="%" disabled={disabled} onChange={value => onChange(current => current.kind === 'text' || current.kind === 'audio' ? current : { ...current, colorGrading: { ...DEFAULT_COLOR_GRADING, ...current.colorGrading, lutIntensity: value } })} />}</Section>{COLOR_GROUPS.map(group => <Section key={group.key} title={t('grading.controls.' + group.key)}>{group.controls.map(control => <RangeField key={control.key} label={t('grading.controls.' + control.key)} value={grading[control.key]} min={control.min} max={100} disabled={disabled} onChange={value => onChange(current => current.kind === 'text' || current.kind === 'audio' ? current : { ...current, colorGrading: { ...DEFAULT_COLOR_GRADING, ...current.colorGrading, [control.key]: value } })} />)}</Section>)}</>
  }
  const effects = clip.effects ?? []
  const updateEffects = (update: (effects: MediaProjectEffect[]) => MediaProjectEffect[]) => onChange(current => current.kind === 'text' || current.kind === 'audio' ? current : { ...current, effects: update(current.effects ?? []) })
  return <MediaProjectInspectorEffects clip={clip} disabled={disabled} onChange={onChange} videoEffects={<>
    <div className="media-project-adjust-lut"><SelectField label={t('mediaInspector.fx.add')} value="" placeholder={t(effects.length === MEDIA_PROJECT_EFFECTS.length ? 'mediaInspector.fx.allAdded' : 'mediaInspector.fx.add')} disabled={disabled || effects.length === MEDIA_PROJECT_EFFECTS.length} menuClassName="media-project-adjust-select-menu" options={MEDIA_PROJECT_EFFECTS.filter(entry => !effects.some(effect => effect.kind === entry.kind)).map(entry => ({ value: entry.kind, label: t('mediaInspector.fx.names.' + entry.kind) }))} onChange={kind => { const entry = MEDIA_PROJECT_EFFECTS.find(item => item.kind === kind); if (entry) updateEffects(current => toggleMediaProjectEffect(current, entry.kind)) }} /></div>
    {effects.length ? <div className="media-project-adjust-effects">{effects.map(effect => <EffectRow key={effect.kind} effect={effect} disabled={disabled}
      onChange={value => updateEffects(current => setMediaProjectEffectIntensity(current, effect.kind, value))}
      onParameter={(key, value) => updateEffects(current => setMediaProjectEffectParameter(current, effect.kind, key, value))}
      onEnabled={() => updateEffects(current => current.map(item => item.kind === effect.kind ? { ...item, enabled: item.enabled === false } : item))}
      onReset={() => updateEffects(current => current.map(item => item.kind === effect.kind ? { kind: item.kind, intensity: MEDIA_PROJECT_EFFECT_DEFAULT_INTENSITY } : item))}
      onRemove={() => updateEffects(current => current.filter(item => item.kind !== effect.kind))}
    />)}</div> : <p className="media-project-adjust-empty">{t('mediaInspector.fx.empty')}</p>}
  </>} />
}

function TextAdjust({ clip, tab, subtitle, disabled, projectSize, onChange }: { clip: MediaProjectTextClip; tab: AdjustTab; subtitle: boolean; disabled: boolean; projectSize: { width: number; height: number }; onChange: MediaProjectAdjustPanelProps['onChange'] }) {
  const { t, i18n } = useTranslation()
  const textLabel = (key: string) => t('mediaInspector.textStyle.' + key)
  const style = clip.style
  const upload = useRef<HTMLInputElement>(null)
  const [fonts, setFonts] = useState(mediaProjectCustomFonts)
  const [fontIssue, setFontIssue] = useState<MediaProjectFontError['reason'] | 'uploadFailed' | 'temporary'>()
  const [uploading, setUploading] = useState(false)
  useEffect(() => {
    const refresh = () => setFonts(mediaProjectCustomFonts())
    window.addEventListener(MEDIA_PROJECT_FONTS_CHANGED, refresh)
    void restoreMediaProjectFonts().then(refresh)
    return () => window.removeEventListener(MEDIA_PROJECT_FONTS_CHANGED, refresh)
  }, [])
  useEffect(() => { if (tab === 'style') void loadMediaProjectFontCatalog().catch(() => setFontIssue('catalogFailed')) }, [tab])
  const changeStyle = (patch: Partial<MediaProjectTextClip['style']>) => onChange(current => current.kind === 'text' ? { ...current, style: { ...current.style, ...patch } } : current)
  const changeFont = async (fontFamily: string) => {
    setFontIssue(undefined)
    await prepareMediaProjectFont({ ...style, fontFamily }, clip.text)
    changeStyle({ fontFamily })
  }
  const fontOptions = [...Object.entries(MEDIA_PROJECT_FONT_GROUPS).flatMap(([group, families]) => families.map(font => ({ value: font, label: font, group: textLabel(group), fontFamily: font }))), ...fonts.map(font => ({ value: font, label: font, group: textLabel('uploaded'), fontFamily: font }))]
  if (!fontOptions.some(option => option.value === style.fontFamily)) fontOptions.unshift({ value: style.fontFamily, label: style.fontFamily, group: textLabel('current'), fontFamily: style.fontFamily })
  if (tab === 'transform') return <Section title={t('mediaInspector.transform')}>
    <RangeField label={t('mediaInspector.x')} value={((style.x ?? .5) - .5) * projectSize.width} min={-1920} max={1920} unit="px" disabled={disabled} onChange={value => changeStyle({ x: .5 + value / projectSize.width })} />
    <RangeField label={t('mediaInspector.y')} value={((style.y ?? .87) - .5) * projectSize.height} min={-1080} max={1080} unit="px" disabled={disabled} onChange={value => changeStyle({ y: .5 + value / projectSize.height })} />
    <RangeField label={t('mediaInspector.scaleX')} value={(style.scaleX ?? 1) * 100} min={0} max={300} unit="%" disabled={disabled} onChange={value => changeStyle({ scaleX: value / 100 })} />
    <RangeField label={t('mediaInspector.scaleY')} value={(style.scaleY ?? 1) * 100} min={0} max={300} unit="%" disabled={disabled} onChange={value => changeStyle({ scaleY: value / 100 })} />
    <RangeField label={t('mediaInspector.rotation')} value={style.rotation ?? 0} min={-180} max={180} unit="°" disabled={disabled} onChange={value => changeStyle({ rotation: value })} />
    <RangeField label={t('mediaInspector.opacity')} value={(style.opacity ?? 1) * 100} min={0} max={100} unit="%" disabled={disabled} onChange={value => changeStyle({ opacity: value / 100 })} />
  </Section>
  return <>
    <Section title={subtitle ? t('subtitleEditor.content') : textLabel('content')}><textarea aria-label={subtitle ? t('subtitleEditor.content') : textLabel('content')} dir="auto" className="media-project-adjust-text-preview" value={clip.text} maxLength={2000} disabled={disabled} style={{ fontFamily: style.fontFamily }} onChange={event => onChange(current => current.kind === 'text' ? { ...current, text: event.target.value } : current)} /></Section>
    {subtitle && <Section title={textLabel('position')}><div className="media-project-adjust-align" role="group" aria-label={textLabel('position')}>{([{ key: 'top', y: .13 }, { key: 'middle', y: .5 }, { key: 'bottom', y: .87 }]).map(position => <button key={position.key} type="button" disabled={disabled} aria-pressed={Math.abs((style.y ?? .87) - position.y) < .001} onClick={() => changeStyle({ x: .5, y: position.y })}>{textLabel(position.key)}</button>)}</div></Section>}
    <Section title={t('subtitleEditor.font')}>
      <div className="media-project-adjust-lut"><span>{t('subtitleEditor.font')}</span><SelectField label={t('subtitleEditor.font')} value={style.fontFamily} disabled={disabled} menuClassName="media-project-adjust-select-menu" options={fontOptions} onChange={fontFamily => { void changeFont(fontFamily).catch(error => setFontIssue(mediaProjectFontIssue(error))) }} /></div>
      <input ref={upload} type="file" accept={MEDIA_PROJECT_FONT_ACCEPT} hidden aria-label={textLabel('customFile')} disabled={disabled || uploading} onChange={event => {
        const input = event.currentTarget, file = input.files?.[0]
        if (!file) return
        setUploading(true); setFontIssue(undefined)
        void uploadMediaProjectFont(file).then(async result => { await changeFont(result.fontFamily); if (!result.persisted) setFontIssue('temporary') }).catch(error => setFontIssue(mediaProjectFontIssue(error, 'uploadFailed'))).finally(() => { setUploading(false); input.value = '' })
      }} />
      <button type="button" disabled={disabled || uploading} onClick={() => upload.current?.click()}>{textLabel(uploading ? 'loading' : 'upload')}</button>
      {fontIssue && <p className="media-project-adjust-empty" role="alert">{textLabel(fontIssue)}</p>}
      <RangeField label={t('subtitleEditor.size')} value={style.fontSize} min={subtitle ? 12 : 8} max={500} unit="px" slider={subtitle} disabled={disabled} onChange={value => changeStyle({ fontSize: value })} />
      {subtitle ? <div className="media-project-adjust-lut"><span>{t('subtitleEditor.weight')}</span><SelectField label={t('subtitleEditor.weight')} value={String(style.fontWeight)} disabled={disabled} menuClassName="media-project-adjust-select-menu" options={[...new Set([style.fontWeight, 300, 400, 500, 600, 700, 800])].sort((a, b) => a - b).map(weight => ({ value: String(weight), label: weight.toLocaleString(i18n.language) }))} onChange={weight => changeStyle({ fontWeight: Number(weight) })} /></div> : <div className="media-project-adjust-align" role="group" aria-label={textLabel('style')}><span>{t('mediaInspector.style')}</span><button type="button" aria-label={textLabel('bold')} aria-pressed={style.fontWeight === 700} disabled={disabled} onClick={() => changeStyle({ fontWeight: style.fontWeight === 700 ? 400 : 700 })}><strong>B</strong></button><button type="button" aria-label={textLabel('italic')} aria-pressed={style.fontStyle === 'italic'} disabled={disabled} onClick={() => changeStyle({ fontStyle: style.fontStyle === 'italic' ? 'normal' : 'italic' })}><em>I</em></button><button type="button" aria-label={textLabel('underline')} aria-pressed={style.textDecoration === 'underline'} disabled={disabled} onClick={() => changeStyle({ textDecoration: style.textDecoration === 'underline' ? 'none' : 'underline' })}><span style={{ textDecoration: 'underline' }}>U</span></button></div>}
    </Section>
    <Section title={textLabel('alignment')}><div className="media-project-adjust-align" role="group" aria-label={textLabel('alignment')}><span>{t('mediaInspector.align')}</span>{(['left', 'center', 'right'] as const).map(value => <button key={value} type="button" aria-label={value === 'center' ? textLabel('centerText') : t('mediaInspector.' + value)} aria-pressed={style.textAlign === value} disabled={disabled} onClick={() => changeStyle({ textAlign: value })}><MediaProjectIcon name={`align-${value}`} size={14} /></button>)}</div></Section>
    {!subtitle && <Section title={textLabel('canvasPosition')}><div className="media-project-adjust-align" role="group" aria-label={textLabel('canvasPosition')}><button type="button" disabled={disabled} onClick={() => changeStyle({ x: .5 })}>{t('mediaInspector.centerX')}</button><button type="button" disabled={disabled} onClick={() => changeStyle({ y: .5 })}>{t('mediaInspector.centerY')}</button><button type="button" disabled={disabled} onClick={() => changeStyle({ x: .5, y: .5 })}>{t('mediaInspector.centerCanvas')}</button></div></Section>}
    <Section title={t('mediaInspector.color')}><div className="media-project-adjust-color"><span>{t('subtitleEditor.color')}</span><ColorField label={t('subtitleEditor.color')} value={style.color} disabled={disabled} onChange={color => changeStyle({ color })} /></div><ColorAlphaField label={textLabel('background')} value={style.backgroundColor ?? 'transparent'} disabled={disabled} onChange={backgroundColor => changeStyle({ backgroundColor })} /><button type="button" disabled={disabled || !style.backgroundColor || style.backgroundColor === 'transparent'} onClick={() => onChange(current => { if (current.kind !== 'text') return current; const next = { ...current.style }; delete next.backgroundColor; return { ...current, style: next } })}>{textLabel('removeBackground')}</button></Section>
    {!subtitle && <><Section title={textLabel('stroke')}><div className="media-project-adjust-color"><span>{textLabel('strokeColor')}</span><ColorField label={textLabel('strokeColor')} value={style.strokeColor ?? '#000000'} disabled={disabled} onChange={strokeColor => changeStyle({ strokeColor })} /></div><RangeField label={textLabel('strokeWidth')} value={style.strokeWidth ?? 0} min={0} max={20} unit="px" slider={false} disabled={disabled} onChange={strokeWidth => changeStyle({ strokeWidth })} /></Section><Section title={textLabel('shadow')}><ColorAlphaField label={textLabel('shadowColor')} value={style.shadowColor ?? '#000000'} disabled={disabled} onChange={shadowColor => changeStyle({ shadowColor })} /><RangeField label={textLabel('offsetX')} value={style.shadowOffsetX ?? 0} min={-50} max={50} unit="px" slider={false} disabled={disabled} onChange={shadowOffsetX => changeStyle({ shadowOffsetX })} /><RangeField label={textLabel('offsetY')} value={style.shadowOffsetY ?? 0} min={-50} max={50} unit="px" slider={false} disabled={disabled} onChange={shadowOffsetY => changeStyle({ shadowOffsetY })} /><RangeField label={textLabel('blur')} value={style.shadowBlur ?? 0} min={0} max={50} unit="px" slider={false} disabled={disabled} onChange={shadowBlur => changeStyle({ shadowBlur })} /></Section></>}
    <Section title={textLabel('spacing')}><RangeField label={textLabel('lineHeight')} value={style.lineHeight} min={.5} max={subtitle ? 5 : 3} step={.1} slider={subtitle} disabled={disabled} onChange={value => changeStyle({ lineHeight: value })} /><RangeField label={textLabel('letterSpacing')} value={style.letterSpacing} min={subtitle ? -20 : -10} max={subtitle ? 100 : 50} unit="px" slider={subtitle} disabled={disabled} onChange={value => changeStyle({ letterSpacing: value })} /></Section>
  </>
}

export function MediaProjectAdjustPanel({ clip, track, disabled = false, onChange, onBeginChange, onEndChange, currentMs = 0, getCurrentMs, hasLinkedAudio, onSpeedChange, projectSize = { width: 1920, height: 1080 }, sourceSize, onCrop }: MediaProjectAdjustPanelProps) {
  const { t, i18n } = useTranslation()
  const time = (ms: number) => (ms / 1000).toLocaleString(i18n.language, { style: 'unit', unit: 'second', unitDisplay: 'short', minimumFractionDigits: 2, maximumFractionDigits: 2 })
  const tabs = clip ? mediaProjectAdjustTabs(clip, track) : []
  const [selectedTab, setSelectedTab] = useState<AdjustTab>('transform')
  const active = tabs.includes(selectedTab) ? selectedTab : tabs[0] ?? 'transform'
  const gesture = useRef(false)
  const endChange = useRef(onEndChange)
  endChange.current = onEndChange
  useEffect(() => {
    const end = () => { if (gesture.current) { gesture.current = false; endChange.current?.() } }
    document.addEventListener('pointerup', end)
    document.addEventListener('pointercancel', end)
    return () => { document.removeEventListener('pointerup', end); document.removeEventListener('pointercancel', end); end() }
  }, [])
  if (!clip) return <div className="media-project-adjust-empty-state"><MediaProjectIcon name="sliders" size={28} /><strong>{t('mediaInspector.unselected')}</strong><span>{t('mediaInspector.selectClip')}</span></div>
  const locked = disabled || Boolean(track?.locked)
  const name = clip.kind === 'text' ? clip.text || t('mediaInspector.textClip') : clip.title || ({ video: t('mediaInspector.videoClip'), audio: t('mediaInspector.audioClip'), image: t('mediaInspector.imageClip') }[clip.kind])
  const begin = (target: EventTarget) => { if (!locked && target instanceof window.HTMLInputElement && target.type === 'range' && !gesture.current) { gesture.current = true; onBeginChange?.() } }
  const end = () => { if (gesture.current) { gesture.current = false; onEndChange?.() } }
  return <ColorFieldChangeContext value={{ onBeginChange, onEndChange }}><div className="media-project-adjust-panel" onPointerDownCapture={event => begin(event.target)} onKeyDownCapture={event => { if (gestureKeys.has(event.key)) begin(event.target) }} onKeyUpCapture={event => { if (gestureKeys.has(event.key)) end() }} onBlurCapture={end}>
    {active !== 'effects' && <header className="media-project-adjust-heading"><div><strong dir="auto">{name}</strong><span>{track?.kind === 'subtitle' ? t('subtitleEditor.label') : clip.kind === 'text' ? t('canvasItem.text') : clip.kind === 'video' ? t('canvasResults.video') : clip.kind === 'image' ? t('canvasResults.image') : t('mediaInspector.audio')} · {time(clip.durationMs)}</span></div>{locked && <span className="media-project-adjust-locked">{t(track?.locked ? 'mediaInspector.locked' : 'mediaInspector.unavailable')}</span>}</header>}
    <div className="media-project-adjust-tabs" role="tablist" aria-label={t('mediaInspector.tabs')}>{tabs.map(tab => <button key={tab} id={`adjust-tab-${tab}`} type="button" role="tab" aria-selected={active === tab} aria-controls={`adjust-panel-${tab}`} onClick={() => setSelectedTab(tab)}><MediaProjectIcon name={tabIcons[tab]} size={13} />{t('mediaInspector.' + tab)}</button>)}</div>
    <div className="media-project-adjust-scroll" id={`adjust-panel-${active}`} role="tabpanel" aria-labelledby={`adjust-tab-${active}`}>
      {active === 'speed' && clip.kind !== 'text' ? <MediaProjectSpeedPanel clip={clip} disabled={locked} currentMs={currentMs} getCurrentMs={getCurrentMs} hasLinkedAudio={hasLinkedAudio} onChange={onChange} onSpeedChange={onSpeedChange} onBeginChange={onBeginChange} onEndChange={onEndChange} /> : clip.kind === 'text' ? <TextAdjust clip={clip} tab={active} subtitle={track?.kind === 'subtitle'} disabled={locked} projectSize={projectSize} onChange={onChange} /> : <MediaAdjust clip={clip} tab={active} disabled={locked} projectSize={projectSize} sourceSize={sourceSize} onCrop={onCrop} onChange={onChange} />}
      {active === 'transform' && clip.kind !== 'audio' && <BlendControls clip={clip} disabled={locked} onChange={onChange} />}
      {active !== 'effects' && <Section title={t('mediaInspector.clip')}><dl className="media-project-adjust-meta"><div><dt>{t('mediaInspector.start')}</dt><dd>{time(clip.startMs)}</dd></div><div><dt>{t('mediaInspector.duration')}</dt><dd>{time(clip.durationMs)}</dd></div></dl></Section>}
    </div>
  </div></ColorFieldChangeContext>
}
