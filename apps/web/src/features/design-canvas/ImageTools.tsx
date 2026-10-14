import { useEffect, useMemo, useRef, useState, type CSSProperties } from 'react'
import type { ImageCanvasNode, ImageModelConfig, ModelListing } from '@monkeyai/protocol'
import { HugeiconsIcon } from '@hugeicons/react'
import { Maximize01Icon, Minimize01Icon } from '@hugeicons/core-free-icons'
import { Button } from '@monkeyai/ui/components/button'

export interface ImageGenerationParameters {
  aspectRatio: string
  quality: '1K' | '2K' | '4K'
}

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

export function ImagePromptComposer({ node, models = [], disabled, onSubmit, onAspectRatioChange }: {
  node: ImageCanvasNode
  models?: ModelListing[]
  disabled?: boolean
  onSubmit?(prompt: string, parameters: ImageGenerationParameters): Promise<void> | void
  onAspectRatioChange?(aspectRatio: string): Promise<void> | void
}) {
  const [prompt, setPrompt] = useState('')
  const [submitting, setSubmitting] = useState(false)
  const [expanded, setExpanded] = useState(false)
  const [settingsOpen, setSettingsOpen] = useState(false)
  const [aspectRatio, setAspectRatio] = useState('')
  const [quality, setQuality] = useState('')
  const settingsPanel = useRef<HTMLElement>(null)
  const settingsTrigger = useRef<HTMLButtonElement>(null)
  const imageModels = useMemo(() => models.filter(model => model.kind === 'image' && model.ready), [models])
  const imageModel = imageModels[0]
  const config = imageModel?.image_config
  const qualities = config?.qualities ?? []
  const selectedQuality = qualities.includes(quality) ? quality : qualities.includes(config?.default_quality ?? '') ? config!.default_quality! : qualities[0] ?? ''
  const ratios = useMemo(() => imageAspectRatios(config, selectedQuality), [config, selectedQuality])
  const containerAspectRatio = closestImageAspectRatio(node, ratios)
  const selectedAspectRatio = ratios.includes(aspectRatio) ? aspectRatio : containerAspectRatio || (ratios.includes(config?.default_aspect_ratio ?? '') ? config!.default_aspect_ratio! : ratios[0] ?? '')
  const [ratioWidth, ratioHeight] = selectedAspectRatio.split(':').map(Number)
  const approximateRatio = selectedAspectRatio && !aspectRatio && Math.abs(Math.log((node.width / node.height) / (ratioWidth / ratioHeight))) > 0.015
  const aspectRatioLabel = `${approximateRatio ? '≈ ' : ''}${selectedAspectRatio || '不可用'}`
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

  const copyNodeId = () => {
    if (typeof navigator !== 'undefined' && navigator.clipboard?.writeText) void navigator.clipboard.writeText(node.id).catch(() => {})
  }

  return <form className={'design-image-composer' + (expanded ? ' is-expanded' : '')} aria-label="重新生成图片" onPointerDown={event => event.stopPropagation()} onWheel={event => event.stopPropagation()} onSubmit={event => {
    event.preventDefault()
    if (!prompt.trim() || !onSubmit || submitting || disabled || !operationSupported || !selectedAspectRatio || !selectedQuality) return
    setSubmitting(true)
    void Promise.resolve().then(() => onSubmit(prompt.trim(), { aspectRatio: selectedAspectRatio, quality: selectedQuality as ImageGenerationParameters['quality'] })).then(() => setPrompt('')).catch(() => {}).finally(() => setSubmitting(false))
  }}>
    <div className="design-image-composer-body">
      <button type="button" className="design-image-add" aria-label="添加参考图片" title="参考图片将在后续版本开放" disabled>＋</button>
      <Button type="button" variant="ghost" size="icon-sm" className="design-image-expand" aria-label={expanded ? '收起输入框' : '展开输入框'} title={expanded ? '收起输入框' : '展开输入框'} onClick={() => setExpanded(value => !value)}>
        <HugeiconsIcon icon={expanded ? Minimize01Icon : Maximize01Icon} size={14} strokeWidth={1.6} aria-hidden="true" />
      </Button>
      <textarea aria-label="图片生成描述" maxLength={20000} rows={6} placeholder="描述希望重新生成的图片内容…" value={prompt} disabled={disabled || submitting} onChange={event => setPrompt(event.target.value)} onKeyDown={event => { if (event.key === 'Enter' && !event.shiftKey && !event.nativeEvent.isComposing) { event.preventDefault(); event.currentTarget.form?.requestSubmit() } }} />
      <div className="design-image-composer-meta"><button type="button" onClick={copyNodeId}>复制ID</button><span className="design-image-copy-icon" aria-hidden="true" /><span className="design-image-text-icon" aria-hidden="true">T</span><span>{prompt.length} / 20000</span></div>
    </div>
    {settingsOpen && <section ref={settingsPanel} className="design-image-settings" role="dialog" aria-label="图片生成设置">
      <span className="design-image-settings-label">比例</span>
      <div className="design-image-ratio-grid">{ratios.map(value => <button type="button" key={value} className={selectedAspectRatio === value ? 'is-selected' : undefined} aria-pressed={selectedAspectRatio === value} onClick={() => { setAspectRatio(value); void onAspectRatioChange?.(value) }}><span className="design-image-ratio-preview" style={ratioPreviewStyle(value)} aria-hidden="true" /><span>{value}</span></button>)}</div>
      <span className="design-image-settings-label">清晰度</span>
      <div className="design-image-quality-options">{qualities.map(value => <button type="button" key={value} className={selectedQuality === value ? 'is-selected' : undefined} aria-pressed={selectedQuality === value} onClick={() => {
        setQuality(value)
        const nextRatios = imageAspectRatios(config, value)
        const nextRatio = nextRatios.includes(selectedAspectRatio) ? selectedAspectRatio : nextRatios.includes(config?.default_aspect_ratio ?? '') ? config!.default_aspect_ratio! : nextRatios[0]
        if (nextRatio && nextRatio !== selectedAspectRatio) { setAspectRatio(nextRatio); void onAspectRatioChange?.(nextRatio) }
      }}>{value.toLowerCase()}</button>)}</div>
      {!operationSupported && <span role="status">当前模型不支持图片{operation === 'edit' ? '编辑' : '生成'}</span>}
    </section>}
    <div className="design-image-composer-controls">
      <span className="design-image-model" title={imageModel?.display_name ?? '默认图片模型'}><svg viewBox="0 0 16 16" aria-hidden="true"><path d="M2 7v2M4 5v6M6 3.5v9M8 6v4M10 4.5v7M12 6v4M14 7v2" /></svg><span>{imageModel?.display_name ?? '默认图片模型'}</span></span>
      <span className="design-image-divider" aria-hidden="true" />
      <button ref={settingsTrigger} type="button" className="design-image-settings-trigger" aria-label={`图片生成参数：${aspectRatioLabel}，${selectedQuality || '不可用'}`} title={`容器尺寸：${node.width} × ${node.height}；生成比例：${selectedAspectRatio || '不可用'}`} aria-expanded={settingsOpen} onClick={() => setSettingsOpen(value => !value)}><span className="design-image-ratio-summary"><span className="design-image-ratio-icon" aria-hidden="true" />{aspectRatioLabel}</span><span>·</span><span>{selectedQuality.toLowerCase() || '不可用'}</span></button>
      <span className="design-image-control-spacer" />
      {submitting && <span className="design-image-submit-status" role="status">正在创建图片…</span>}
      <button type="submit" aria-label="开始重新生成图片" disabled={disabled || submitting || !prompt.trim() || !onSubmit || !operationSupported || !selectedAspectRatio || !selectedQuality}>{submitting ? '…' : <svg viewBox="0 0 16 16" aria-hidden="true"><path d="M8 12.5V3.5M4.5 7 8 3.5 11.5 7" /></svg>}</button>
    </div>
  </form>
}
