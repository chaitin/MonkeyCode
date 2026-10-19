/**
 * [INPUT]: 个人媒体型号预设、模型详情与设置仓库。
 * [OUTPUT]: 媒体表单状态与纯字段组件，各类型草稿独立保留；不创建弹窗，不试发付费请求。
 * [POS]: ModelDialog 的媒体分支，复用父级稳定弹窗与类型选择器。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
import { useEffect, useState } from 'react'
import { useTranslation } from 'react-i18next'
import { videoParameterAllowed, videoParameterConstraint, type ImageModelConfig, type UserModel, type UserModelInput, type UserVideoModelConfig } from '@monkeyai/protocol'
import { Field, FieldDescription, FieldLabel } from '@monkeyai/ui/components/field'
import { Input } from '@monkeyai/ui/components/input'
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@monkeyai/ui/components/select'
import { useSettings } from '@/features/settings/store'
import { MEDIA_MODEL_PRESETS, presetForModel, userVideoConfig } from '@/features/settings/media-models'
import { SecretInput } from '@/shared/ui/SecretInput'

export type EditableModelKind = 'text' | 'image' | 'video'
export function ModelKindField({ kind, onChange, disabled }: { kind: EditableModelKind; onChange(kind: EditableModelKind): void; disabled?: boolean }) {
  const { t } = useTranslation()
  return <Choice id="model-kind" label={t('settings.models.media.kind')} value={kind} values={['text', 'image', 'video']} labels={Object.fromEntries(['text', 'image', 'video'].map(value => [value, t('settings.models.media.' + value)]))} disabled={disabled} onChange={value => onChange(value as EditableModelKind)} />
}

function Choice({ id, label, value, values, labels, disabled, onChange }: { id: string; label: string; value: string; values: string[]; labels?: Record<string, string>; disabled?: boolean; onChange(value: string): void }) {
  const items = Object.fromEntries(values.map(value => [value, labels?.[value] ?? value]))
  return <Field><FieldLabel htmlFor={id}>{label}</FieldLabel><Select items={items} value={value} disabled={disabled} onValueChange={value => { if (value) onChange(value) }}><SelectTrigger id={id}><SelectValue /></SelectTrigger><SelectContent>{values.map(value => <SelectItem key={value} value={value}>{items[value]}</SelectItem>)}</SelectContent></Select></Field>
}

type MediaKind = 'image' | 'video'
interface MediaDraft {
  presetId: string
  name: string
  upstream: string
  url: string
  key: string
  image: ImageModelConfig
  video: UserVideoModelConfig
}
function initialDraft(kind: MediaKind): MediaDraft {
  const preset = MEDIA_MODEL_PRESETS.find(preset => preset.kind === kind)!
  return { presetId: preset.id, name: '', upstream: preset.modelId, url: '', key: '', image: structuredClone(preset.image ?? {}), video: structuredClone(preset.video ?? { modes: [], defaults: {} }) }
}

export function useMediaModelForm({ id, kind, model }: { id: string | null; kind: EditableModelKind; model: UserModel | null }) {
  const { t } = useTranslation()
  const save = useSettings(state => state.saveModel)
  // 草稿按类型保存，切换字段不需要靠 key 重建包含弹窗的组件。
  const [drafts, setDrafts] = useState(() => ({ image: initialDraft('image'), video: initialDraft('video') }))
  const mediaKind = kind === 'video' ? 'video' : 'image'
  const draft = drafts[mediaKind]
  const { presetId, name, upstream, url, key, image, video } = draft
  const presets = MEDIA_MODEL_PRESETS.filter(preset => preset.kind === kind)
  const preset = presets.find(preset => preset.id === presetId)
  const update = (patch: Partial<MediaDraft>) => setDrafts(previous => ({ ...previous, [mediaKind]: { ...previous[mediaKind], ...patch } }))
  useEffect(() => {
    if (model?.kind !== 'image' && model?.kind !== 'video') return
    const modelKind = model.kind === 'video' ? 'video' : 'image'
    setDrafts(previous => ({ ...previous, [modelKind]: {
      presetId: presetForModel(model)?.id ?? '', name: model.display_name, upstream: model.model_id, url: model.base_url, key: '',
      image: structuredClone(model.image_config ?? {}), video: structuredClone(model.video_config ?? { modes: [], defaults: {} }),
    } }))
  }, [model])
  const selectPreset = (id: string) => {
    const next = presets.find(item => item.id === id)!
    update({ presetId: id, upstream: next.modelId, image: structuredClone(next.image ?? {}), video: structuredClone(next.video ?? { modes: [], defaults: {} }) })
  }
  let validUrl = false
  try { const parsed = new URL(url.trim()); validUrl = ['http:', 'https:'].includes(parsed.protocol) && !parsed.username && !parsed.password && (kind !== 'video' || !parsed.search && !parsed.hash) } catch { /* incomplete URL */ }
  const imageValid = Boolean(image.qualities?.length && image.aspect_ratios?.length && image.qualities.includes(image.default_quality ?? '') && image.aspect_ratios.includes(image.default_aspect_ratio ?? ''))
  const videoValid = Boolean(preset?.video && video.modes.length && video.modes.every(mode => preset.video!.modes.includes(mode) && preset.video!.params.every(definition => {
    const values = video.defaults[mode] ?? {}
    const constraint = videoParameterConstraint({ ...preset.video!, limits: video.limits }, mode, definition.name, values)
    return constraint && videoParameterAllowed(values[definition.name], definition, constraint)
  })))
  const capabilitiesValid = kind === 'image' ? imageValid : videoValid
  const valid = Boolean(preset && (!id || model) && name.trim() && upstream.trim() && (!preset.fixedModel || upstream === preset.modelId) && validUrl && (id || key.trim()) && capabilitiesValid)
  const submit = () => {
    if (!valid || !preset || kind === 'text') return Promise.reject(new Error(t('settings.models.media.invalid')))
    const common = { display_name: name.trim(), model_id: upstream.trim(), base_url: url.trim(), provider: preset.provider, ...(key.trim() ? { api_key: key.trim() } : {}) }
    const input: UserModelInput = kind === 'image'
      ? { ...common, kind, protocol: 'image_generation', image_config: { qualities: image.qualities, aspect_ratios: image.aspect_ratios, default_quality: image.default_quality, default_aspect_ratio: image.default_aspect_ratio } }
      : { ...common, kind, protocol: 'video_generation', video_config: userVideoConfig(video) }
    return save(input, id ?? undefined)
  }
  return { draft, preset, presets, update, selectPreset, capabilitiesValid, valid, submit, editing: Boolean(id), apiKeyConfigured: Boolean(model?.api_key_configured) }
}

export function MediaModelFields({ form }: { form: ReturnType<typeof useMediaModelForm> }) {
  const { t } = useTranslation()
  const { draft, preset, presets, update, selectPreset, capabilitiesValid, editing, apiKeyConfigured } = form
  return <>
    {/* 型号列表换类型时只重建此下拉框，避免控件内部选项状态反写其他类型草稿。 */}
    <Choice key={presets[0]?.kind} id="media-preset" label={t('settings.models.media.providerModel')} value={draft.presetId} values={presets.map(item => item.id)} labels={Object.fromEntries(presets.map(item => [item.id, item.label]))} onChange={selectPreset} />
    {!preset && <p role="alert" className="text-sm text-destructive">{t('settings.models.media.unsupported')}</p>}
    <Field><FieldLabel htmlFor="model-name">{t('settings.models.displayName')}</FieldLabel><Input id="model-name" value={draft.name} required onChange={event => update({ name: event.target.value })} /></Field>
    <Field><FieldLabel htmlFor="model-upstream">{t('settings.models.model')}</FieldLabel><Input id="model-upstream" value={draft.upstream} readOnly={preset?.fixedModel} required onChange={event => update({ upstream: event.target.value })} /><FieldDescription>{t('settings.models.media.modelHint')}</FieldDescription></Field>
    <Field><FieldLabel htmlFor="model-url">{t('settings.models.baseUrl')}</FieldLabel><Input id="model-url" type="url" value={draft.url} required placeholder="https://api.example.com/v1" onChange={event => update({ url: event.target.value })} /><FieldDescription>{t('settings.models.media.urlHint')}</FieldDescription></Field>
    <Field><FieldLabel htmlFor="model-key">{t('settings.models.apiKey')}</FieldLabel><SecretInput id="model-key" autoComplete="off" value={draft.key} required={!editing} placeholder={t(apiKeyConfigured ? 'settings.models.apiKeyKeep' : 'settings.models.apiKeyNew')} onChange={event => update({ key: event.target.value })} /></Field>
    {preset && !capabilitiesValid && <p role="alert" className="text-sm text-destructive">{t('settings.models.media.invalidCapabilities')}</p>}
  </>
}
