/**
 * [INPUT]: 依赖图片模型配置、画布选择、当前界面语言和本地图片功能状态。
 * [OUTPUT]: 提供生成与编辑图片的输入框，按模型约束提交原始比例、清晰度与提示词。
 * [POS]: 图片生成交互，不负责旧任务恢复或远端模型提交。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
import { useTranslation } from 'react-i18next'
import { useEffect, useMemo, useRef, useState, type CSSProperties } from 'react'
import type { ImageCanvasNode, ImageModelConfig, ModelListing } from '@monkeyai/protocol'
import { HugeiconsIcon } from '@hugeicons/react'
import { ArrowUp02Icon, Maximize01Icon, Minimize01Icon, PlusSignIcon } from '@hugeicons/core-free-icons'
import { Button } from '@monkeyai/ui/components/button'
import { useDesignCanvas } from '@/entities/design-canvas/store'
import { submitOnEnter } from '@/shared/ui/prompt-keys'
import '@/shared/ui/composer.css'

export interface ImageGenerationParameters {
  aspectRatio: string
  quality: '1K' | '2K' | '4K'
  model?: string
}

const PROMPT_LIMIT = 20_000

const MODEL_ICON = <svg viewBox="0 0 16 16" aria-hidden="true"><path d="M2 7v2M4 5v6M6 3.5v9M8 6v4M10 4.5v7M12 6v4M14 7v2" /></svg>
// 与会话输入框的媒体模型面板同一个对勾，尺寸写在属性上，不受各处 svg 规则影响
const MODEL_CHECK = <svg viewBox="0 0 16 16" width={13} height={13} aria-hidden="true" fill="none" stroke="currentColor" strokeWidth={1.6} strokeLinecap="round" strokeLinejoin="round"><path d="M3.5 8.5l3 3 6-7" /></svg>

export function imageAspectRatios(config: ImageModelConfig | undefined, quality: string): string[] {
  const ratios = config?.aspect_ratios ?? []
  const allowed = config?.allowed_aspect_ratios?.[quality]
  return allowed ? ratios.filter(ratio => allowed.includes(ratio)) : ratios
}

function closestImageAspectRatio(node: ImageCanvasNode, ratios: string[]): string {
  const aspect = node.width / node.height
  if (!Number.isFinite(aspect) || aspect <= 0) return ''
  let closest = ''
  let distance = Infinity
  for (const value of ratios) {
    const [width, height] = value.split(':').map(Number)
    const difference = Math.abs(Math.log(aspect / (width / height)))
    if (difference < distance) { closest = value; distance = difference }
  }
  return closest
}

function ratioPreviewStyle(value: string): CSSProperties {
  const [width, height] = value.split(':').map(Number)
  const scale = 15 / Math.max(width ?? 1, height ?? 1)
  return { width: Math.max(6, Math.round((width ?? 1) * scale)), height: Math.max(6, Math.round((height ?? 1) * scale)) }
}

export function ImagePromptComposer({ sessionId, node, models = [], disabled, unavailable, onSubmit, onAspectRatioChange }: {
  sessionId: string
  node: ImageCanvasNode
  models?: ModelListing[]
  unavailable?: boolean
  disabled?: boolean
  onSubmit?(prompt: string, parameters: ImageGenerationParameters): Promise<void> | void
  onAspectRatioChange?(aspectRatio: string): Promise<void> | void
}) {
  const { t, i18n } = useTranslation()
  const label = (key: string, values?: Record<string, string | number>) => t('imageEdit.prompt.' + key, values)
  const number = useMemo(() => new Intl.NumberFormat(i18n.language), [i18n.language])
  const unavailableLabel = t('videoEdit.generation.unavailable')
  const [prompt, setPrompt] = useState('')
  const [submitting, setSubmitting] = useState(false)
  const [expanded, setExpanded] = useState(false)
  const [settingsOpen, setSettingsOpen] = useState(false)
  const [aspectRatio, setAspectRatio] = useState('')
  const [quality, setQuality] = useState('')
  const [modelOpen, setModelOpen] = useState(false)
  const modelId = useDesignCanvas(state => state.imageGenerationModels[sessionId] ?? '')
  const settingsPanel = useRef<HTMLElement>(null)
  const settingsTrigger = useRef<HTMLButtonElement>(null)
  const modelPanel = useRef<HTMLElement>(null)
  const modelTrigger = useRef<HTMLButtonElement>(null)
  const imageModels = useMemo(() => models.filter(model => model.kind === 'image' && model.ready), [models])
  const imageModel = useMemo(() => imageModels.find(model => model.id === modelId || model.model === modelId) ?? (modelId ? undefined : imageModels[0]), [imageModels, modelId])
  const canChooseModel = imageModels.length > 1 || (!imageModel && imageModels.length > 0)
  // 配了什么就说什么：一个图片模型都没有时不摆模型入口，也不写「默认图片模型」占位
  const imageModelName = imageModel?.display_name ?? ''
  const config = imageModel?.image_config
  const qualities = config?.qualities ?? []
  const selectedQuality = qualities.includes(quality) ? quality : qualities.includes(config?.default_quality ?? '') ? config!.default_quality! : qualities[0] ?? ''
  const ratios = useMemo(() => imageAspectRatios(config, selectedQuality), [config, selectedQuality])
  const containerAspectRatio = closestImageAspectRatio(node, ratios)
  const selectedAspectRatio = ratios.includes(aspectRatio) ? aspectRatio : containerAspectRatio || (ratios.includes(config?.default_aspect_ratio ?? '') ? config!.default_aspect_ratio! : ratios[0] ?? '')
  const [ratioWidth, ratioHeight] = selectedAspectRatio.split(':').map(Number)
  const approximateRatio = selectedAspectRatio && !aspectRatio && Math.abs(Math.log((node.width / node.height) / (ratioWidth / ratioHeight))) > 0.015
  const aspectRatioLabel = `${approximateRatio ? '≈ ' : ''}${selectedAspectRatio || unavailableLabel}`
  const operation = node.empty ? 'generate' : 'edit'
  const operationSupported = !config?.operations || config.operations.includes(operation)

  useEffect(() => { setAspectRatio('') }, [node.id, node.width, node.height])

  useEffect(() => {
    if (!settingsOpen) return
    const closeOutside = (event: PointerEvent) => {
      const target = event.target as Node | null
      if (!target || settingsPanel.current?.contains(target) || settingsTrigger.current?.contains(target)) return
      setSettingsOpen(false)
    }
    document.addEventListener('pointerdown', closeOutside, true)
    return () => document.removeEventListener('pointerdown', closeOutside, true)
  }, [settingsOpen])

  useEffect(() => {
    if (!modelOpen) return
    const closeOutside = (event: PointerEvent) => {
      const target = event.target as Node | null
      if (!target || modelPanel.current?.contains(target) || modelTrigger.current?.contains(target)) return
      setModelOpen(false)
    }
    document.addEventListener('pointerdown', closeOutside, true)
    return () => document.removeEventListener('pointerdown', closeOutside, true)
  }, [modelOpen])

  // 换模型后比例、清晰度都要按新模型的可选项重算，否则会提交新模型不支持的参数
  const selectImageModel = (model: ModelListing) => {
    useDesignCanvas.getState().selectImageGenerationModel(sessionId, model.id)
    setQuality('')
    setAspectRatio('')
    setModelOpen(false)
  }

  const copyNodeId = () => {
    if (typeof navigator !== 'undefined' && navigator.clipboard?.writeText) void navigator.clipboard.writeText(node.id).catch(() => {})
  }

  return <div className="conversation-composer" data-canvas-layout><form className={'composer-frame design-image-composer' + (expanded ? ' is-expanded' : '')} aria-label={label(operation === 'generate' ? 'create' : 'edit')} onPointerDown={event => event.stopPropagation()} onWheel={event => event.stopPropagation()} onSubmit={event => {
    event.preventDefault()
    if (!prompt.trim() || !onSubmit || submitting || disabled || unavailable || !imageModel || !operationSupported || !selectedAspectRatio || !selectedQuality) return
    setSubmitting(true)
    void Promise.resolve().then(() => onSubmit(prompt.trim(), { aspectRatio: selectedAspectRatio, quality: selectedQuality as ImageGenerationParameters['quality'], ...(imageModel ? { model: imageModel.id } : {}) })).then(() => setPrompt('')).catch(() => {}).finally(() => setSubmitting(false))
  }}>
    <div className="design-image-composer-body">
      <Button type="button" variant="ghost" size="icon-xs" className="design-image-add composer-tool composer-attachment" aria-label={label('reference')} title={label('referenceHint')} disabled><HugeiconsIcon icon={PlusSignIcon} size={14} strokeWidth={1.8} className="composer-attachment-icon" aria-hidden="true" /></Button>
      <Button type="button" variant="ghost" size="icon-sm" className="design-image-expand" aria-label={t(expanded ? 'composer.collapseInput' : 'composer.expandInput')} title={t(expanded ? 'composer.collapseInput' : 'composer.expandInput')} onClick={() => setExpanded(value => !value)}>
        <HugeiconsIcon icon={expanded ? Minimize01Icon : Maximize01Icon} size={14} strokeWidth={1.6} aria-hidden="true" />
      </Button>
      <textarea dir="auto" aria-label={label('description')} maxLength={PROMPT_LIMIT} rows={3} placeholder={label(operation === 'generate' ? 'createHint' : 'editHint')} value={prompt} disabled={unavailable || disabled || submitting} onChange={event => setPrompt(event.target.value)} onKeyDown={submitOnEnter} />
      <div className="design-image-composer-meta"><button type="button" onClick={copyNodeId}>{t('videoEdit.generation.copyId')}</button><span className="design-image-copy-icon" aria-hidden="true" /><span className="design-image-text-icon" aria-hidden="true">T</span><span><bdi dir="ltr">{number.format(prompt.length)} / {number.format(PROMPT_LIMIT)}</bdi></span></div>
    </div>
    {modelOpen && canChooseModel && <section ref={modelPanel} className="design-image-model-picker-popover" role="dialog" aria-label={label('model')}><div className="design-image-model-options">{imageModels.map(model => {
      const active = imageModel?.id === model.id
      return <button type="button" key={model.id} className={active ? 'is-selected' : undefined} aria-pressed={active} onClick={() => selectImageModel(model)}><bdi>{model.display_name}</bdi>{active && MODEL_CHECK}</button>
    })}</div></section>}
    {settingsOpen && <section ref={settingsPanel} className="design-image-settings" role="dialog" aria-label={label('settings')}>
      <span className="design-image-settings-label">{t('videoEdit.generation.ratio')}</span>
      <div className="design-image-ratio-grid">{ratios.map(value => <button type="button" key={value} className={selectedAspectRatio === value ? 'is-selected' : undefined} aria-pressed={selectedAspectRatio === value} onClick={() => { setAspectRatio(value); void onAspectRatioChange?.(value) }}><span className="design-image-ratio-preview" style={ratioPreviewStyle(value)} aria-hidden="true" /><span dir="ltr">{value}</span></button>)}</div>
      <span className="design-image-settings-label">{t('videoEdit.generation.resolution')}</span>
      <div className="design-image-quality-options">{qualities.map(value => <button type="button" key={value} className={selectedQuality === value ? 'is-selected' : undefined} aria-pressed={selectedQuality === value} onClick={() => {
        setQuality(value)
        const nextRatios = imageAspectRatios(config, value)
        const nextRatio = nextRatios.includes(selectedAspectRatio) ? selectedAspectRatio : nextRatios.includes(config?.default_aspect_ratio ?? '') ? config!.default_aspect_ratio! : nextRatios[0]
        if (nextRatio && nextRatio !== selectedAspectRatio) { setAspectRatio(nextRatio); void onAspectRatioChange?.(nextRatio) }
      }}>{value.toLowerCase()}</button>)}</div>
      {!operationSupported && <span role="status">{label(operation === 'edit' ? 'cannotEdit' : 'cannotCreate')}</span>}
    </section>}
    <div className="design-image-composer-controls">
      {imageModels.length > 0 && <>
        {canChooseModel ? <button ref={modelTrigger} type="button" className="design-image-model" title={imageModelName ? label('changeModel', { model: imageModelName }) : label('missingModel')} aria-label={imageModelName ? label('selectedModel', { model: imageModelName }) : label('model')} aria-expanded={modelOpen} onClick={() => { setModelOpen(value => !value); setSettingsOpen(false) }}>
          {MODEL_ICON}
          <span><bdi>{imageModelName || label('model')}</bdi></span>
        </button> : <span className="design-image-model" title={imageModelName}>
          {MODEL_ICON}
          <span><bdi>{imageModelName}</bdi></span>
        </span>}
        <span className="design-image-divider" aria-hidden="true" />
      </>}
      <button ref={settingsTrigger} type="button" className="design-image-settings-trigger" aria-label={label('summary', { ratio: aspectRatioLabel, quality: selectedQuality || unavailableLabel })} title={label('dimensions', { width: node.width, height: node.height, ratio: selectedAspectRatio || unavailableLabel })} aria-expanded={settingsOpen} onClick={() => { setSettingsOpen(value => !value); setModelOpen(false) }}><span className="design-image-ratio-summary"><span className="design-image-ratio-icon" aria-hidden="true" /><bdi>{aspectRatioLabel}</bdi></span><span>·</span><span>{selectedQuality.toLowerCase() || unavailableLabel}</span></button>
      <span className="design-image-control-spacer" />
      {submitting && <span className="design-image-submit-status" role="status">{label('pending')}</span>}
      <Button type="submit" size="icon-sm" className="composer-send" aria-label={label(operation === 'generate' ? 'create' : 'submitEdit')} disabled={unavailable || disabled || submitting || !prompt.trim() || !onSubmit || !imageModel || !operationSupported || !selectedAspectRatio || !selectedQuality}>{submitting ? '…' : <HugeiconsIcon icon={ArrowUp02Icon} size={19} strokeWidth={2} aria-hidden="true" />}</Button>
    </div>
  </form></div>
}
