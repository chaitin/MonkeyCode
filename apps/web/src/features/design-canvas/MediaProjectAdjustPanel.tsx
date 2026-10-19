import { useEffect, useRef, useState, type ReactNode } from 'react'
import { SelectField } from '@/shared/ui/SelectField'
import { MEDIA_PROJECT_EFFECT_PARAMETERS, type MediaProjectClip, type MediaProjectEffect, type MediaProjectEffectParameter, type MediaProjectMediaClip, type MediaProjectTextClip, type MediaProjectTrack, type MediaProjectTransform } from '@monkeyai/protocol'
import { MEDIA_PROJECT_EFFECTS, MEDIA_PROJECT_EFFECT_DEFAULT_INTENSITY, setMediaProjectEffectIntensity, setMediaProjectEffectParameter, toggleMediaProjectEffect } from './media-project-effects'
import { COLOR_GROUPS, DEFAULT_COLOR_GRADING, LUT_PRESETS, presetLut } from './color-grading'
import { DEFAULT_MEDIA_PROJECT_TRANSFORM, mediaProjectAlignment } from './media-project-adjustments'
import { MEDIA_PROJECT_FONT_ACCEPT, MEDIA_PROJECT_FONT_GROUPS, MEDIA_PROJECT_FONTS_CHANGED, loadMediaProjectFontCatalog, mediaProjectCustomFonts, prepareMediaProjectFont, restoreMediaProjectFonts, uploadMediaProjectFont } from './media-project-fonts'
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
const tabNames: Record<AdjustTab, string> = { transform: '变换', color: '颜色', effects: '效果', audio: '音频', style: '样式', speed: '速度' }
const tabIcons = { transform: 'move', color: 'palette', effects: 'sparkles', audio: 'volume', style: 'text', speed: 'speed' } as const
const effectNames = new Map(MEDIA_PROJECT_EFFECTS.map(effect => [effect.kind, effect.label]))
const effectParameterNames: Record<MediaProjectEffectParameter, string> = { value: '数值', radius: '半径', amount: '数量', size: '大小', midpoint: '中点', feather: '羽化', angle: '角度', distance: '距离', centerX: '中心 X', centerY: '中心 Y', offsetX: '偏移 X', offsetY: '偏移 Y', blur: '模糊', opacity: '不透明度' }
const time = (value: number) => `${(value / 1000).toFixed(2)} 秒`
const gestureKeys = new Set(['ArrowLeft', 'ArrowRight', 'ArrowUp', 'ArrowDown', 'Home', 'End', 'PageUp', 'PageDown'])

export function mediaProjectAdjustTabs(clip: MediaProjectClip, track?: MediaProjectTrack): AdjustTab[] {
  if (clip.kind === 'audio') return ['audio']
  if (clip.kind === 'text') return track?.kind === 'subtitle' ? ['style'] : ['transform', 'style']
  return clip.kind === 'video' ? ['transform', 'color', 'effects', 'audio', 'speed'] : ['transform', 'color', 'effects', 'speed']
}

function Section({ title, children, onReset, disabled }: { title: string; children: ReactNode; onReset?(): void; disabled?: boolean }) {
  return <section className="media-project-adjust-section"><div className="media-project-adjust-section-title"><h4>{title}</h4>{onReset && <button type="button" disabled={disabled} aria-label={`重置${title}`} onClick={onReset}>重置</button>}</div>{children}</section>
}

function BlendControls({ clip, disabled, onChange }: { clip: MediaProjectClip; disabled: boolean; onChange: MediaProjectAdjustPanelProps['onChange'] }) {
  const update = (patch: Pick<MediaProjectClip, 'blendMode' | 'blendOpacity'>) => onChange(current => {
    if (current.kind === 'audio') return current
    const { blendMode, blendOpacity, ...rest } = current
    // 与 Provider 文字回显的字段顺序一致，不能因 JSON 键序变化误清保存后的撤销历史。
    return { ...rest, blendMode: patch.blendMode ?? blendMode ?? 'normal', blendOpacity: patch.blendOpacity ?? blendOpacity ?? 100 }
  })
  return <Section title="混合"><div className="media-project-adjust-lut"><span>混合模式</span><SelectField label="混合模式" value={clip.blendMode ?? 'normal'} options={MEDIA_PROJECT_BLEND_OPTIONS} menuClassName="media-project-adjust-select-menu" disabled={disabled} onChange={value => { const option = MEDIA_PROJECT_BLEND_OPTIONS.find(item => item.value === value); if (option) update({ blendMode: option.value }) }} /></div><RangeField label="混合不透明度" value={clip.blendOpacity ?? 100} min={0} max={100} unit="%" disabled={disabled} onChange={blendOpacity => update({ blendOpacity })} /><p className="media-project-adjust-empty">与下方画面合成；独立于变换中的不透明度。</p></Section>
}

function RangeField({ label, value, min, max, step = 1, unit = '', slider = true, disabled, onChange }: { label: string; value: number; min: number; max: number; step?: number; unit?: string; slider?: boolean; disabled: boolean; onChange: (value: number) => void }) {
  return <label className="media-project-adjust-range"><span><span>{label}</span><span className="media-project-adjust-number"><input aria-label={`${label}数值`} type="number" min={min} max={max} step={step} value={Number(value.toFixed(2))} disabled={disabled} onChange={event => { if (event.target.value !== '' && Number.isFinite(event.target.valueAsNumber)) onChange(Math.max(min, Math.min(max, event.target.valueAsNumber))) }} /><span>{unit}</span></span></span>{slider && <input aria-label={label} type="range" min={min} max={max} step={step} value={value} disabled={disabled} onChange={event => onChange(Number(event.target.value))} />}</label>
}

function ColorAlphaField({ label, value, disabled, onChange }: { label: string; value: string; disabled: boolean; onChange(value: string): void }) {
  const rgb = /^#[0-9a-f]{6}/i.test(value) ? value.slice(0, 7) : '#000000'
  const alpha = value === 'transparent' ? 0 : value.length === 9 ? parseInt(value.slice(7), 16) / 255 : 1
  const color = (next: string, opacity: number) => opacity >= 1 ? next : `${next}${Math.round(opacity * 255).toString(16).padStart(2, '0')}`
  return <><label className="media-project-adjust-color"><span>{label}</span><input aria-label={label} type="color" value={rgb} disabled={disabled} onChange={event => onChange(color(event.target.value, value === 'transparent' ? 1 : alpha))} /></label><RangeField label={`${label}不透明度`} value={Math.round(alpha * 100)} min={0} max={100} unit="%" disabled={disabled} onChange={next => onChange(color(rgb, next / 100))} /></>
}

function EffectRow({ effect, disabled, onChange, onParameter, onEnabled, onReset, onRemove }: { effect: MediaProjectEffect; disabled: boolean; onChange(value: number): void; onParameter(key: MediaProjectEffectParameter, value: number): void; onEnabled(): void; onReset(): void; onRemove(): void }) {
  const name = effectNames.get(effect.kind) ?? effect.kind
  const enabled = effect.enabled !== false
  return <div className={`media-project-adjust-effect${enabled ? '' : ' is-disabled'}`}>
    <div className="media-project-adjust-effect-heading"><span>{name}</span><div><button type="button" aria-label={`${enabled ? '停用' : '启用'}${name}`} aria-pressed={enabled} disabled={disabled} onClick={onEnabled}>{enabled ? '已启用' : '已停用'}</button><button type="button" aria-label={`重置${name}`} disabled={disabled} onClick={onReset}>重置</button><button type="button" aria-label={`移除${name}`} disabled={disabled} onClick={onRemove}>移除</button></div></div>
    <RangeField label={`${name}强度`} value={effect.intensity * 100} min={0} max={100} unit="%" disabled={disabled || !enabled} onChange={value => onChange(value / 100)} />
    {Object.entries(MEDIA_PROJECT_EFFECT_PARAMETERS[effect.kind]).map(([key, definition]) => <RangeField key={key} label={`${name}${effect.kind === 'glow' && key === 'amount' ? '光强' : effectParameterNames[key as MediaProjectEffectParameter]}`} value={effect.params?.[key as MediaProjectEffectParameter] ?? definition.default} min={definition.min} max={definition.max} step={definition.step} unit={definition.unit} disabled={disabled || !enabled} onChange={value => onParameter(key as MediaProjectEffectParameter, value)} />)}
  </div>
}

function MediaAdjust({ clip, tab, disabled, projectSize, sourceSize, onCrop, onChange }: { clip: MediaProjectMediaClip; tab: AdjustTab; disabled: boolean; projectSize: { width: number; height: number }; sourceSize?: { width: number; height: number }; onCrop?: MediaProjectAdjustPanelProps['onCrop']; onChange: MediaProjectAdjustPanelProps['onChange'] }) {
  const transform = clip.transform ?? DEFAULT_MEDIA_PROJECT_TRANSFORM
  const changeTransform = (patch: Partial<MediaProjectTransform>) => onChange(current => current.kind === 'text' || current.kind === 'audio' ? current : { ...current, transform: { ...DEFAULT_MEDIA_PROJECT_TRANSFORM, ...current.transform, ...patch } })
  if (tab === 'audio') return <Section title="音频" onReset={() => onChange(current => current.kind === 'text' ? current : { ...current, volume: 1 })} disabled={disabled}><RangeField label="音量" value={(clip.volume ?? 1) * 100} min={0} max={100} unit="%" disabled={disabled} onChange={value => onChange(current => current.kind === 'text' ? current : { ...current, volume: value / 100 })} /></Section>
  if (tab === 'transform') return <><Section title="变换" onReset={() => onChange(current => current.kind === 'text' || current.kind === 'audio' ? current : { ...current, transform: { ...DEFAULT_MEDIA_PROJECT_TRANSFORM } })} disabled={disabled}>
    <RangeField label="X 位置" value={(transform.x - .5) * projectSize.width} min={-1920} max={1920} unit="px" disabled={disabled} onChange={value => changeTransform({ x: .5 + value / projectSize.width })} />
    <RangeField label="Y 位置" value={(transform.y - .5) * projectSize.height} min={-1080} max={1080} unit="px" disabled={disabled} onChange={value => changeTransform({ y: .5 + value / projectSize.height })} />
    <RangeField label="X 缩放" value={transform.scaleX * 100} min={0} max={300} unit="%" disabled={disabled} onChange={value => changeTransform({ scaleX: value / 100 })} />
    <RangeField label="Y 缩放" value={transform.scaleY * 100} min={0} max={300} unit="%" disabled={disabled} onChange={value => changeTransform({ scaleY: value / 100 })} />
    <RangeField label="旋转" value={transform.rotation} min={-180} max={180} unit="°" disabled={disabled} onChange={value => changeTransform({ rotation: value })} />
    <RangeField label="不透明度" value={transform.opacity * 100} min={0} max={100} unit="%" disabled={disabled} onChange={value => changeTransform({ opacity: value / 100 })} />
    <RangeField label="圆角" value={transform.borderRadius ?? 0} min={0} max={200} unit="px" disabled={disabled} onChange={value => changeTransform({ borderRadius: value })} />
    <div className="media-project-adjust-align" role="group" aria-label="适配模式"><span>适配模式</span>{(['contain', 'cover', 'stretch'] as const).map(mode => <button key={mode} type="button" aria-pressed={transform.fitMode === mode} disabled={disabled} onClick={() => changeTransform({ fitMode: mode })}>{mode === 'contain' ? '适应' : mode === 'cover' ? '填充' : '拉伸'}</button>)}</div>
  </Section>{onCrop && <Section title="画面裁剪"><button type="button" className="media-project-crop-start" disabled={disabled} onClick={() => onCrop(clip)}>{transform.crop ? '调整裁剪' : '裁剪画面'}</button>{transform.crop && <><p className="media-project-adjust-empty">裁剪区域：{Math.round(transform.crop.width * 100)}% × {Math.round(transform.crop.height * 100)}%<br />位置：({Math.round(transform.crop.x * 100)}%, {Math.round(transform.crop.y * 100)}%)</p><button type="button" disabled={disabled} onClick={() => changeTransform({ crop: undefined })}>重置裁剪</button></>}</Section>}<Section title="对齐"><div className="media-project-adjust-align" role="group" aria-label="水平对齐"><span>水平</span>{([{ value: 'left', label: '左对齐' }, { value: 'center-x', label: '水平居中' }, { value: 'right', label: '右对齐' }] as const).map(item => <button key={item.value} type="button" disabled={disabled} onClick={() => changeTransform(mediaProjectAlignment(transform, sourceSize ?? projectSize, projectSize, item.value))}>{item.label}</button>)}</div><div className="media-project-adjust-align" role="group" aria-label="垂直对齐"><span>垂直</span>{([{ value: 'top', label: '顶部对齐' }, { value: 'center-y', label: '垂直居中' }, { value: 'bottom', label: '底部对齐' }] as const).map(item => <button key={item.value} type="button" disabled={disabled} onClick={() => changeTransform(mediaProjectAlignment(transform, sourceSize ?? projectSize, projectSize, item.value))}>{item.label}</button>)}</div><button type="button" disabled={disabled} onClick={() => changeTransform({ x: .5, y: .5 })}>画布居中</button></Section></>
  if (tab === 'color') {
    const grading = clip.colorGrading ?? DEFAULT_COLOR_GRADING
    return <><Section title="调色" onReset={() => onChange(current => current.kind === 'text' || current.kind === 'audio' ? current : { ...current, colorGrading: { ...DEFAULT_COLOR_GRADING } })} disabled={disabled}><p className="media-project-adjust-empty">拖动滑块，当前画面实时更新；暂停时同样生效。</p><div className="media-project-adjust-lut"><span>预设</span><SelectField label="调色预设" disabled={disabled} value={grading.lut?.name ?? ''} menuClassName="media-project-adjust-select-menu" options={[{ value: '', label: '无' }, ...(grading.lut && !LUT_PRESETS.some(name => name === grading.lut?.name) ? [{ value: grading.lut.name, label: grading.lut.name }] : []), ...LUT_PRESETS.map(name => ({ value: name, label: name }))]} onChange={name => { const lut = name === grading.lut?.name ? grading.lut : presetLut(name); onChange(current => { if (current.kind === 'text' || current.kind === 'audio') return current; const next = { ...DEFAULT_COLOR_GRADING, ...current.colorGrading }; delete next.lut; return { ...current, colorGrading: lut ? { ...next, lut, lutIntensity: 100 } : next } }) }} /></div>{grading.lut && <RangeField label="预设强度" value={grading.lutIntensity} min={0} max={100} unit="%" disabled={disabled} onChange={value => onChange(current => current.kind === 'text' || current.kind === 'audio' ? current : { ...current, colorGrading: { ...DEFAULT_COLOR_GRADING, ...current.colorGrading, lutIntensity: value } })} />}</Section>{COLOR_GROUPS.map(group => <Section key={group.title} title={group.title}>{group.controls.map(control => <RangeField key={control.key} label={control.label} value={grading[control.key]} min={control.min} max={100} disabled={disabled} onChange={value => onChange(current => current.kind === 'text' || current.kind === 'audio' ? current : { ...current, colorGrading: { ...DEFAULT_COLOR_GRADING, ...current.colorGrading, [control.key]: value } })} />)}</Section>)}</>
  }
  const effects = clip.effects ?? []
  const updateEffects = (update: (effects: MediaProjectEffect[]) => MediaProjectEffect[]) => onChange(current => current.kind === 'text' || current.kind === 'audio' ? current : { ...current, effects: update(current.effects ?? []) })
  return <MediaProjectInspectorEffects clip={clip} disabled={disabled} onChange={onChange} videoEffects={<>
    <div className="media-project-adjust-lut"><SelectField label="添加效果" value="" placeholder={effects.length === MEDIA_PROJECT_EFFECTS.length ? '已添加全部效果' : '+ 添加效果'} disabled={disabled || effects.length === MEDIA_PROJECT_EFFECTS.length} menuClassName="media-project-adjust-select-menu" options={MEDIA_PROJECT_EFFECTS.filter(entry => !effects.some(effect => effect.kind === entry.kind)).map(entry => ({ value: entry.kind, label: entry.label }))} onChange={kind => { const entry = MEDIA_PROJECT_EFFECTS.find(item => item.kind === kind); if (entry) updateEffects(current => toggleMediaProjectEffect(current, entry.kind)) }} /></div>
    {effects.length ? <div className="media-project-adjust-effects">{effects.map(effect => <EffectRow key={effect.kind} effect={effect} disabled={disabled}
      onChange={value => updateEffects(current => setMediaProjectEffectIntensity(current, effect.kind, value))}
      onParameter={(key, value) => updateEffects(current => setMediaProjectEffectParameter(current, effect.kind, key, value))}
      onEnabled={() => updateEffects(current => current.map(item => item.kind === effect.kind ? { ...item, enabled: item.enabled === false } : item))}
      onReset={() => updateEffects(current => current.map(item => item.kind === effect.kind ? { kind: item.kind, intensity: MEDIA_PROJECT_EFFECT_DEFAULT_INTENSITY } : item))}
      onRemove={() => updateEffects(current => current.filter(item => item.kind !== effect.kind))}
    />)}</div> : <p className="media-project-adjust-empty">No effects applied</p>}
  </>} />
}

function TextAdjust({ clip, tab, subtitle, disabled, projectSize, onChange }: { clip: MediaProjectTextClip; tab: AdjustTab; subtitle: boolean; disabled: boolean; projectSize: { width: number; height: number }; onChange: MediaProjectAdjustPanelProps['onChange'] }) {
  const style = clip.style
  const upload = useRef<HTMLInputElement>(null)
  const [fonts, setFonts] = useState(mediaProjectCustomFonts)
  const [fontError, setFontError] = useState('')
  const [uploading, setUploading] = useState(false)
  useEffect(() => {
    const refresh = () => setFonts(mediaProjectCustomFonts())
    window.addEventListener(MEDIA_PROJECT_FONTS_CHANGED, refresh)
    void restoreMediaProjectFonts().then(refresh)
    return () => window.removeEventListener(MEDIA_PROJECT_FONTS_CHANGED, refresh)
  }, [])
  useEffect(() => { if (tab === 'style') void loadMediaProjectFontCatalog().catch(error => setFontError(error.message)) }, [tab])
  const changeStyle = (patch: Partial<MediaProjectTextClip['style']>) => onChange(current => current.kind === 'text' ? { ...current, style: { ...current.style, ...patch } } : current)
  const changeFont = async (fontFamily: string) => {
    setFontError('')
    try { await prepareMediaProjectFont({ ...style, fontFamily }, clip.text); changeStyle({ fontFamily }) } catch (error) { setFontError(error instanceof Error ? error.message : '字体加载失败') }
  }
  const fontOptions = [...Object.entries(MEDIA_PROJECT_FONT_GROUPS).flatMap(([group, families]) => families.map(font => ({ value: font, label: font, group, fontFamily: font }))), ...fonts.map(font => ({ value: font, label: font, group: 'Custom Uploads', fontFamily: font }))]
  if (!fontOptions.some(option => option.value === style.fontFamily)) fontOptions.unshift({ value: style.fontFamily, label: style.fontFamily, group: '当前字体', fontFamily: style.fontFamily })
  if (tab === 'transform') return <Section title="变换">
    <RangeField label="X 位置" value={((style.x ?? .5) - .5) * projectSize.width} min={-1920} max={1920} unit="px" disabled={disabled} onChange={value => changeStyle({ x: .5 + value / projectSize.width })} />
    <RangeField label="Y 位置" value={((style.y ?? .87) - .5) * projectSize.height} min={-1080} max={1080} unit="px" disabled={disabled} onChange={value => changeStyle({ y: .5 + value / projectSize.height })} />
    <RangeField label="X 缩放" value={(style.scaleX ?? 1) * 100} min={0} max={300} unit="%" disabled={disabled} onChange={value => changeStyle({ scaleX: value / 100 })} />
    <RangeField label="Y 缩放" value={(style.scaleY ?? 1) * 100} min={0} max={300} unit="%" disabled={disabled} onChange={value => changeStyle({ scaleY: value / 100 })} />
    <RangeField label="旋转" value={style.rotation ?? 0} min={-180} max={180} unit="°" disabled={disabled} onChange={value => changeStyle({ rotation: value })} />
    <RangeField label="不透明度" value={(style.opacity ?? 1) * 100} min={0} max={100} unit="%" disabled={disabled} onChange={value => changeStyle({ opacity: value / 100 })} />
  </Section>
  return <>
    <Section title={subtitle ? '字幕内容' : '文字内容'}><textarea aria-label={subtitle ? '字幕内容' : '文字内容'} className="media-project-adjust-text-preview" value={clip.text} maxLength={2000} disabled={disabled} style={{ fontFamily: style.fontFamily }} onChange={event => onChange(current => current.kind === 'text' ? { ...current, text: event.target.value } : current)} /></Section>
    {subtitle && <Section title="字幕位置"><div className="media-project-adjust-align" role="group" aria-label="字幕位置">{([{ label: '顶部', y: .13 }, { label: '居中', y: .5 }, { label: '底部', y: .87 }]).map(position => <button key={position.label} type="button" disabled={disabled} aria-pressed={Math.abs((style.y ?? .87) - position.y) < .001} onClick={() => changeStyle({ x: .5, y: position.y })}>{position.label}</button>)}</div></Section>}
    <Section title="字体">
      <div className="media-project-adjust-lut"><span>字体</span><SelectField label="字体" value={style.fontFamily} disabled={disabled} menuClassName="media-project-adjust-select-menu" options={fontOptions} onChange={fontFamily => { void changeFont(fontFamily) }} /></div>
      <input ref={upload} type="file" accept={MEDIA_PROJECT_FONT_ACCEPT} hidden aria-label="自定义字体文件" disabled={disabled || uploading} onChange={event => {
        const input = event.currentTarget, file = input.files?.[0]
        if (!file) return
        setUploading(true); setFontError('')
        void uploadMediaProjectFont(file).then(async result => { await changeFont(result.fontFamily); if (!result.persisted) setFontError('字体已加载，但无法持久保存；重新打开后需再次上传') }).catch(error => setFontError(error instanceof Error ? error.message : '字体上传失败')).finally(() => { setUploading(false); input.value = '' })
      }} />
      <button type="button" disabled={disabled || uploading} onClick={() => upload.current?.click()}>{uploading ? '正在加载字体…' : '上传自定义字体'}</button>
      {fontError && <p className="media-project-adjust-empty" role="alert">{fontError}</p>}
      <RangeField label="字号" value={style.fontSize} min={subtitle ? 12 : 8} max={500} unit="px" slider={subtitle} disabled={disabled} onChange={value => changeStyle({ fontSize: value })} />
      {subtitle ? <div className="media-project-adjust-lut"><span>字重</span><SelectField label="字重" value={String(style.fontWeight)} disabled={disabled} menuClassName="media-project-adjust-select-menu" options={[...new Set([style.fontWeight, 300, 400, 500, 600, 700, 800])].sort((a, b) => a - b).map(weight => ({ value: String(weight), label: String(weight) }))} onChange={weight => changeStyle({ fontWeight: Number(weight) })} /></div> : <div className="media-project-adjust-align" role="group" aria-label="文字样式"><span>样式</span><button type="button" aria-label="粗体" aria-pressed={style.fontWeight === 700} disabled={disabled} onClick={() => changeStyle({ fontWeight: style.fontWeight === 700 ? 400 : 700 })}><strong>B</strong></button><button type="button" aria-label="斜体" aria-pressed={style.fontStyle === 'italic'} disabled={disabled} onClick={() => changeStyle({ fontStyle: style.fontStyle === 'italic' ? 'normal' : 'italic' })}><em>I</em></button><button type="button" aria-label="下划线" aria-pressed={style.textDecoration === 'underline'} disabled={disabled} onClick={() => changeStyle({ textDecoration: style.textDecoration === 'underline' ? 'none' : 'underline' })}><span style={{ textDecoration: 'underline' }}>U</span></button></div>}
    </Section>
    <Section title="文字对齐"><div className="media-project-adjust-align" role="group" aria-label="文字对齐"><span>对齐</span>{(['left', 'center', 'right'] as const).map(value => <button key={value} type="button" aria-label={`${value === 'left' ? '左' : value === 'center' ? '居中' : '右'}对齐`} aria-pressed={style.textAlign === value} disabled={disabled} onClick={() => changeStyle({ textAlign: value })}><MediaProjectIcon name={`align-${value}`} size={14} /></button>)}</div></Section>
    {!subtitle && <Section title="画布位置"><div className="media-project-adjust-align" role="group" aria-label="文字画布对齐"><button type="button" disabled={disabled} onClick={() => changeStyle({ x: .5 })}>水平居中</button><button type="button" disabled={disabled} onClick={() => changeStyle({ y: .5 })}>垂直居中</button><button type="button" disabled={disabled} onClick={() => changeStyle({ x: .5, y: .5 })}>画布居中</button></div></Section>}
    <Section title="颜色"><label className="media-project-adjust-color"><span>文字颜色</span><input aria-label="文字颜色" type="color" value={style.color} disabled={disabled} onChange={event => changeStyle({ color: event.target.value })} /></label><ColorAlphaField label="背景颜色" value={style.backgroundColor ?? 'transparent'} disabled={disabled} onChange={backgroundColor => changeStyle({ backgroundColor })} /><button type="button" disabled={disabled || !style.backgroundColor || style.backgroundColor === 'transparent'} onClick={() => onChange(current => { if (current.kind !== 'text') return current; const next = { ...current.style }; delete next.backgroundColor; return { ...current, style: next } })}>移除背景</button></Section>
    {!subtitle && <><Section title="描边"><label className="media-project-adjust-color"><span>描边颜色</span><input aria-label="描边颜色" type="color" value={style.strokeColor ?? '#000000'} disabled={disabled} onChange={event => changeStyle({ strokeColor: event.target.value })} /></label><RangeField label="描边宽度" value={style.strokeWidth ?? 0} min={0} max={20} unit="px" slider={false} disabled={disabled} onChange={strokeWidth => changeStyle({ strokeWidth })} /></Section><Section title="阴影"><ColorAlphaField label="阴影颜色" value={style.shadowColor ?? '#000000'} disabled={disabled} onChange={shadowColor => changeStyle({ shadowColor })} /><RangeField label="阴影 X 偏移" value={style.shadowOffsetX ?? 0} min={-50} max={50} unit="px" slider={false} disabled={disabled} onChange={shadowOffsetX => changeStyle({ shadowOffsetX })} /><RangeField label="阴影 Y 偏移" value={style.shadowOffsetY ?? 0} min={-50} max={50} unit="px" slider={false} disabled={disabled} onChange={shadowOffsetY => changeStyle({ shadowOffsetY })} /><RangeField label="阴影模糊" value={style.shadowBlur ?? 0} min={0} max={50} unit="px" slider={false} disabled={disabled} onChange={shadowBlur => changeStyle({ shadowBlur })} /></Section></>}
    <Section title="间距"><RangeField label="行高" value={style.lineHeight} min={.5} max={subtitle ? 5 : 3} step={.1} slider={subtitle} disabled={disabled} onChange={value => changeStyle({ lineHeight: value })} /><RangeField label="字间距" value={style.letterSpacing} min={subtitle ? -20 : -10} max={subtitle ? 100 : 50} unit="px" slider={subtitle} disabled={disabled} onChange={value => changeStyle({ letterSpacing: value })} /></Section>
  </>
}

export function MediaProjectAdjustPanel({ clip, track, disabled = false, onChange, onBeginChange, onEndChange, currentMs = 0, getCurrentMs, hasLinkedAudio, onSpeedChange, projectSize = { width: 1920, height: 1080 }, sourceSize, onCrop }: MediaProjectAdjustPanelProps) {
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
  if (!clip) return <div className="media-project-adjust-empty-state"><MediaProjectIcon name="sliders" size={28} /><strong>未选中</strong><span>选择一个片段以查看其属性</span></div>
  const locked = disabled || Boolean(track?.locked)
  const name = clip.kind === 'text' ? clip.text || '文本片段' : clip.title || ({ video: '视频片段', audio: '音频片段', image: '图片片段' }[clip.kind])
  const begin = (target: EventTarget) => { if (!locked && target instanceof window.HTMLInputElement && target.type === 'range' && !gesture.current) { gesture.current = true; onBeginChange?.() } }
  const end = () => { if (gesture.current) { gesture.current = false; onEndChange?.() } }
  return <div className="media-project-adjust-panel" onPointerDownCapture={event => begin(event.target)} onKeyDownCapture={event => { if (gestureKeys.has(event.key)) begin(event.target) }} onKeyUpCapture={event => { if (gestureKeys.has(event.key)) end() }} onBlurCapture={end}>
    {active !== 'effects' && <header className="media-project-adjust-heading"><div><strong>{name}</strong><span>{track?.kind === 'subtitle' ? '字幕' : clip.kind === 'text' ? '文字' : clip.kind === 'video' ? '视频' : clip.kind === 'image' ? '图片' : '音频'} · {time(clip.durationMs)}</span></div>{locked && <span className="media-project-adjust-locked">轨道已锁定</span>}</header>}
    <div className="media-project-adjust-tabs" role="tablist" aria-label="片段属性类型">{tabs.map(tab => <button key={tab} id={`adjust-tab-${tab}`} type="button" role="tab" aria-selected={active === tab} aria-controls={`adjust-panel-${tab}`} onClick={() => setSelectedTab(tab)}><MediaProjectIcon name={tabIcons[tab]} size={13} />{tabNames[tab]}</button>)}</div>
    <div className="media-project-adjust-scroll" id={`adjust-panel-${active}`} role="tabpanel" aria-labelledby={`adjust-tab-${active}`}>
      {active === 'speed' && clip.kind !== 'text' ? <MediaProjectSpeedPanel clip={clip} disabled={locked} currentMs={currentMs} getCurrentMs={getCurrentMs} hasLinkedAudio={hasLinkedAudio} onChange={onChange} onSpeedChange={onSpeedChange} onBeginChange={onBeginChange} onEndChange={onEndChange} /> : clip.kind === 'text' ? <TextAdjust clip={clip} tab={active} subtitle={track?.kind === 'subtitle'} disabled={locked} projectSize={projectSize} onChange={onChange} /> : <MediaAdjust clip={clip} tab={active} disabled={locked} projectSize={projectSize} sourceSize={sourceSize} onCrop={onCrop} onChange={onChange} />}
      {active === 'transform' && clip.kind !== 'audio' && <BlendControls clip={clip} disabled={locked} onChange={onChange} />}
      {active !== 'effects' && <Section title="片段"><dl className="media-project-adjust-meta"><div><dt>开始时间</dt><dd>{time(clip.startMs)}</dd></div><div><dt>时长</dt><dd>{time(clip.durationMs)}</dd></div></dl></Section>}
    </div>
  </div>
}
