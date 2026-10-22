/**
 * [INPUT]: 依赖设计目录、会话查询与页面给出的任务可用性。
 * [OUTPUT]: 提供任务类型、模板与设计资源选择组件及目录查询。
 * [POS]: 设计入口展示层；设计不可用时保留普通任务切换并说明原因。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
import { useEffect, useRef, useState } from 'react'
import type { DesignCatalog, DesignCatalogItem, DesignCatalogOrigin, DesignTaskSelection, DesignType } from '@monkeyai/protocol'
import { AlertCircleIcon, ArrowLeft01Icon, ArrowRight01Icon, BubbleChatIcon, Cancel01Icon, CloudServerIcon, File01Icon, GameControllerIcon, Globe02Icon, HardDriveIcon, Image02Icon, MusicNote01Icon, PaintBoardIcon, Refresh01Icon, ServerStack01Icon, SparklesIcon, VideoAiIcon } from '@hugeicons/core-free-icons'
import { HugeiconsIcon } from '@hugeicons/react'
import { useTranslation } from 'react-i18next'
import { Button } from '@monkeyai/ui/components/button'
import { Dialog, DialogContent, DialogDescription, DialogTitle } from '@monkeyai/ui/components/dialog'
import { useSessions } from '@/features/sessions/store'
import { useDesignMedia } from './design-resource-media'
import { designResourceFailure, designResourceFailureKey } from './design-resource-error'
import '@/shared/styles/design-task.css'

export type DesignPrimaryCategory = 'poster' | 'logo' | 'image' | 'prototype' | 'pptx' | 'video'
export type DesignCategory = 'poster' | 'logo' | 'image' | 'prototype' | 'pptx' | 'video'

export function DesignTaskPicker({ active, onChange, disabled, designUnavailable }: { active: boolean; onChange(active: boolean): void; disabled?: boolean; designUnavailable?: string }) {
  const { t } = useTranslation()
  return <div className="design-task-modes" role="group" aria-label={t('design.taskMode')}>
    <button type="button" aria-pressed={!active} disabled={disabled} onClick={() => onChange(false)}>
      <HugeiconsIcon icon={BubbleChatIcon} size={16} strokeWidth={1.7} aria-hidden="true" />{t('design.standardTask')}
    </button>
    <button type="button" aria-pressed={active} disabled={disabled || Boolean(designUnavailable)} title={designUnavailable} onClick={() => onChange(true)}>
      <HugeiconsIcon icon={SparklesIcon} size={16} strokeWidth={1.7} aria-hidden="true" />{t('design.designTask')}
    </button>
  </div>
}

function DetailPreview({ item, videoFailed, onVideoError }: { item: DesignCatalogItem; videoFailed: boolean; onVideoError(): void }) {
  const image = useDesignMedia(item.previewUrl)
  const video = useDesignMedia(item.previewVideoUrl)
  if (item.previewVideoUrl && !videoFailed && video.src) {
    return <video className="design-example-motion" autoPlay muted loop playsInline preload="auto" poster={image.src} src={video.src} ref={startMutedPlayback} onLoadedData={event => startMutedPlayback(event.currentTarget)} onError={() => { video.retry(); onVideoError() }} />
  }
  if (image.src && !image.failed) return <img src={image.src} alt={item.name} onError={image.retry} />
  return <TemplatePreview item={item} index={0} />
}

function SelectionPreviewTemplate({ template }: { template: DesignCatalogItem }) {
  const media = useDesignMedia(template.previewUrl)
  if (!media.src || media.failed) return null
  return <img src={media.src} alt="" onError={media.retry} />
}

export function DesignSelectionChip({ primary, template, onRemove, disabled }: { primary: DesignPrimaryCategory; template?: DesignCatalogItem; onRemove(): void; disabled?: boolean }) {
  const { t } = useTranslation()
  return <div className="design-selection-chip">
    <span>
      <HugeiconsIcon icon={primary === 'poster' || primary === 'image' ? Image02Icon : primary === 'prototype' ? Globe02Icon : primary === 'pptx' ? File01Icon : primary === 'video' ? VideoAiIcon : PaintBoardIcon} size={15} strokeWidth={1.7} aria-hidden="true" />
      {t(primary === 'pptx' ? 'design.pptxDesign' : primary === 'prototype' ? 'design.prototypeDesign' : primary === 'poster' ? 'design.posterDesign' : primary === 'image' ? 'design.imageGeneration' : primary === 'video' ? 'design.videoGeneration' : 'design.logoDesign')}
    </span>
    {template && <span className="design-selection-template" title={template.name}>
      <SelectionPreviewTemplate template={template} />
      <span>{template.name}</span>
    </span>}
    <button type="button" disabled={disabled} aria-label={t('design.clearPrimaryCategory')} onClick={onRemove}>
      <HugeiconsIcon icon={Cancel01Icon} size={13} strokeWidth={1.8} aria-hidden="true" />
    </button>
  </div>
}

export function DesignCategoryPicker({ primary, onPrimaryChange, disabled }: {
  primary?: DesignPrimaryCategory
  onPrimaryChange(primary: DesignPrimaryCategory, category?: DesignCategory): void
  disabled?: boolean
}) {
  const { t } = useTranslation()
  if (!primary) return <div className="design-category-row" role="group" aria-label={t('design.primaryCategory')}>
    <button type="button" disabled={disabled} onClick={() => onPrimaryChange('poster', 'poster')}>
      <HugeiconsIcon icon={Image02Icon} size={16} strokeWidth={1.7} aria-hidden="true" />{t('design.posterDesign')}
    </button>
    <button type="button" disabled={disabled} onClick={() => onPrimaryChange('logo', 'logo')}>
      <HugeiconsIcon icon={PaintBoardIcon} size={16} strokeWidth={1.7} aria-hidden="true" />{t('design.logoDesign')}
    </button>
    <button type="button" disabled={disabled} onClick={() => onPrimaryChange('image', 'image')}>
      <HugeiconsIcon icon={Image02Icon} size={16} strokeWidth={1.7} aria-hidden="true" />{t('design.imageGeneration')}
    </button>
    <button type="button" disabled={disabled} onClick={() => onPrimaryChange('prototype', 'prototype')}>
      <HugeiconsIcon icon={Globe02Icon} size={16} strokeWidth={1.7} aria-hidden="true" />{t('design.prototypeDesign')}
    </button>
    <button type="button" disabled={disabled} onClick={() => onPrimaryChange('pptx', 'pptx')}>
      <HugeiconsIcon icon={File01Icon} size={16} strokeWidth={1.7} aria-hidden="true" />{t('design.pptxDesign')}
    </button>
    <button type="button" disabled={disabled} onClick={() => onPrimaryChange('video', 'video')}>
      <HugeiconsIcon icon={VideoAiIcon} size={16} strokeWidth={1.7} aria-hidden="true" />{t('design.videoGeneration')}
    </button>
    <button type="button" disabled title={t('design.comingSoon')}>
      <HugeiconsIcon icon={PaintBoardIcon} size={16} strokeWidth={1.7} aria-hidden="true" />{t('design.brandDesign')}<span className="design-unavailable-label">{t('design.comingSoon')}</span>
    </button>
    <button type="button" disabled title={t('design.comingSoon')}>
      <HugeiconsIcon icon={BubbleChatIcon} size={16} strokeWidth={1.7} aria-hidden="true" />{t('design.memeDesign')}<span className="design-unavailable-label">{t('design.comingSoon')}</span>
    </button>
    <button type="button" disabled title={t('design.comingSoon')}>
      <HugeiconsIcon icon={GameControllerIcon} size={16} strokeWidth={1.7} aria-hidden="true" />{t('design.gameDesign')}<span className="design-unavailable-label">{t('design.comingSoon')}</span>
    </button>
    <button type="button" disabled title={t('design.comingSoon')}>
      <HugeiconsIcon icon={MusicNote01Icon} size={16} strokeWidth={1.7} aria-hidden="true" />{t('design.audioDesign')}<span className="design-unavailable-label">{t('design.comingSoon')}</span>
    </button>
  </div>
  return null
}

const categoryQueries: Record<DesignCategory, { mode: string; category?: string; query: string }> = {
  poster: { mode: 'image', category: 'posters-typography', query: '' },
  logo: { mode: 'image', category: 'logo', query: '' },
  image: { mode: 'image', category: 'products-ecommerce', query: '' },
  prototype: { mode: 'prototype', query: '' },
  pptx: { mode: 'deck', query: '' },
  video: { mode: 'video', query: '' },
}

/**
 * 设计资源来源角标：在线 hub、服务端快照、或两者都不可用时的内置离线资源。
 * 只做展示，不放按钮；title 与 aria-label 给出完整说明。
 */
function ResourceModeBadge({ source }: { source?: DesignCatalogOrigin }) {
  const { t } = useTranslation()
  const mode = source === 'respub' ? 'online' : source === 'monkeyai' ? 'snapshot' : source === 'bundled' ? 'bundled' : 'unknown'
  const label = t(`design.resourceMode.${mode}`)
  const icon = mode === 'online' ? CloudServerIcon : mode === 'snapshot' ? ServerStack01Icon : mode === 'bundled' ? HardDriveIcon : CloudServerIcon
  return <span className="design-resource-mode" data-mode={mode} title={label} aria-label={label} role="img">
    <HugeiconsIcon icon={icon} size={14} strokeWidth={1.7} aria-hidden="true" />
  </span>
}

export function useDesignCatalog(designType: DesignType | undefined, category: DesignCategory | undefined) {
  const loadCatalog = useSessions((state) => state.designCatalog)
  const [catalog, setCatalog] = useState<DesignCatalog>()
  const [loading, setLoading] = useState(false)
  const [revision, setRevision] = useState(0)
  useEffect(() => {
    if (!designType || !category) {
      setCatalog(undefined)
      setLoading(false)
      return
    }
    let cancelled = false
    setLoading(true)
    void loadCatalog({ designType, ...categoryQueries[category] }).then((next) => {
      if (!cancelled) { setCatalog(next); setLoading(false) }
    }, (error) => {
      if (!cancelled) { setCatalog({ templates: [], designSystems: [], ohMyInspireMcpConnected: false, error: error instanceof Error ? error.message : String(error) }); setLoading(false) }
    })
    return () => { cancelled = true }
  }, [category, designType, loadCatalog, revision])
  return { catalog, loading, retry: () => setRevision(value => value + 1) }
}

export function InspirationGuide() {
  const { t } = useTranslation()
  return <aside className="inspiration-guide" aria-label={t('design.inspirationGuide')}>
    <span className="inspiration-guide-label">{t('design.inspirationGuide')}</span>
    <button type="button" disabled title={t('design.comingSoon')}>
      <HugeiconsIcon icon={SparklesIcon} size={15} strokeWidth={1.7} aria-hidden="true" />
      <span>{t('design.ohMyInspireTemplates')}</span><span className="design-unavailable-label">{t('design.comingSoon')}</span>
    </button>
  </aside>
}

export function DesignExamples({ value, onChange, catalog, loading, onUse, onRetry }: {
  value: DesignTaskSelection
  onChange(value: DesignTaskSelection): void
  catalog?: DesignCatalog
  loading: boolean
  onUse(item: DesignCatalogItem): void
  onRetry?(): void
}) {
  const { t } = useTranslation()
  const loadDetail = useSessions((state) => state.designCatalogDetail)
  const rail = useRef<HTMLDivElement>(null)
  const detailRequest = useRef(0)
  const [selectedItem, setSelectedItem] = useState<DesignCatalogItem | null>(null)
  const [detail, setDetail] = useState<DesignCatalogItem | null>(null)
  const [detailLoading, setDetailLoading] = useState(false)
  const [detailError, setDetailError] = useState<string | null>(null)
  const [detailVideoFailed, setDetailVideoFailed] = useState(false)
  const items = catalog?.templates ?? []
  const openDetail = (item: DesignCatalogItem) => {
    const request = ++detailRequest.current
    setSelectedItem(item)
    setDetail(null)
    setDetailError(null)
    setDetailVideoFailed(false)
    setDetailLoading(true)
    void loadDetail(item.ref.id).then((loaded) => {
      if (detailRequest.current !== request) return
      setDetail({ ...item, ...loaded })
      setDetailLoading(false)
    }, (error) => {
      if (detailRequest.current !== request) return
      setDetailError(error instanceof Error ? error.message : String(error))
      setDetailLoading(false)
    })
  }
  const closeDetail = () => {
    detailRequest.current += 1
    setSelectedItem(null)
    setDetail(null)
    setDetailError(null)
    setDetailLoading(false)
  }
  if (!loading && items.length === 0) {
    const failure = catalog?.error ? designResourceFailure(catalog.error) : null
    return <section className="design-examples" data-design-type={value.designType} aria-labelledby="design-examples-title">
      <header>
        <h2 id="design-examples-title">{t('home.examples')}</h2>
        <ResourceModeBadge source={catalog?.resourceSource} />
      </header>
      <div className="design-examples-empty" role={failure ? 'alert' : 'status'} data-failure={failure?.reason}>
        <span className="design-examples-empty-icon" aria-hidden="true">
          <HugeiconsIcon icon={failure ? AlertCircleIcon : SparklesIcon} size={18} strokeWidth={1.6} />
        </span>
        {failure
          ? <>
              <p className="design-examples-empty-title">{t('design.resourcesUnavailable', { reason: t(designResourceFailureKey(failure)) })}</p>
              <p className="design-examples-empty-hint">{t('design.resourceUnavailableHint')}</p>
              {failure.detail && <p className="design-examples-empty-detail">{failure.detail}</p>}
            </>
          : <p className="design-examples-empty-title">{t('design.templatesEmpty')}</p>}
        {failure && onRetry && <button type="button" className="design-examples-retry" onClick={onRetry}>
          <HugeiconsIcon icon={Refresh01Icon} size={13} strokeWidth={2} aria-hidden="true" />
          {t('session.retry')}
        </button>}
      </div>
    </section>
  }
  const scroll = (direction: -1 | 1) => rail.current?.scrollBy({ left: direction * 520, behavior: window.matchMedia('(prefers-reduced-motion: reduce)').matches ? 'auto' : 'smooth' })
  return <><section className="design-examples" data-design-type={value.designType} aria-labelledby="design-examples-title">
    <header>
      <h2 id="design-examples-title">{t('home.examples')}</h2>
      <div className="design-examples-tools">
        <ResourceModeBadge source={catalog?.resourceSource} />
        <div className="design-example-nav">
          <button type="button" aria-label={t('design.previousExamples')} onClick={() => scroll(-1)}>
            <HugeiconsIcon icon={ArrowLeft01Icon} size={15} strokeWidth={1.8} aria-hidden="true" />
          </button>
          <button type="button" aria-label={t('design.nextExamples')} onClick={() => scroll(1)}>
            <HugeiconsIcon icon={ArrowRight01Icon} size={15} strokeWidth={1.8} aria-hidden="true" />
          </button>
        </div>
      </div>
    </header>
    <div ref={rail} className="design-example-rail">
      {loading
        ? Array.from({ length: 6 }, (_, index) => <div key={index} className="design-example-card is-loading" aria-hidden="true" />)
        : <>
          {items.map((item, index) => {
            const selected = value.templateRef?.id === item.ref.id
            return <button
              key={item.ref.id}
              type="button"
              className="design-example-card"
              aria-pressed={selected}
              title={item.description || item.name}
              onClick={() => openDetail(item)}
            >
              <TemplatePreview item={item} index={index} playOnHover={value.designType === 'prototype' || value.designType === 'slide_deck' || value.designType === 'video'} />
              <span className="design-example-name">{item.name}</span>
            </button>
          })}
          <a
            className="design-example-card design-example-more"
            href="https://design-prompt.app.baizhi.cloud/catalog/templates"
            target="_blank"
            rel="noreferrer"
          >
            <span className="design-example-preview">
              <span className="design-example-more-mark">＋</span>
              <span className="design-example-more-label">{t('design.moreTemplates')}</span>
            </span>
          </a>
        </>}
    </div>
  </section>
    <Dialog open={selectedItem !== null} onOpenChange={(open) => { if (!open) closeDetail() }}>
      {selectedItem && <DialogContent className="design-example-dialog">
        <div className="design-example-detail-media">
          <DetailPreview item={detail ?? selectedItem} key={selectedItem.ref.id} onVideoError={() => setDetailVideoFailed(true)} videoFailed={detailVideoFailed} />
        </div>
        <div className="design-example-detail-copy">
          <DialogTitle>{(detail ?? selectedItem).name}</DialogTitle>
          {detailLoading && <DialogDescription>{t('design.templateDetailLoading')}</DialogDescription>}
          {detailError && <DialogDescription>{t('design.templateDetailError')}: {detailError}</DialogDescription>}
          {detail && (detail.examplePrompt || detail.description) && <DialogDescription className="max-h-[50vh] overflow-y-auto whitespace-pre-wrap text-left">
            {normalizeTemplatePrompt(detail.examplePrompt || detail.description)}
          </DialogDescription>}
          <Button type="button" disabled={!detail || detailLoading || Boolean(detailError)} onClick={() => {
            if (!detail) return
            const prompt = normalizeTemplatePrompt(detail.examplePrompt || detail.description)
            onChange({ ...value, templateRef: detail.ref })
            onUse({ ...detail, examplePrompt: prompt })
            closeDetail()
          }}>
            {t('design.useTemplate')}
          </Button>
        </div>
      </DialogContent>}
    </Dialog>
  </>
}

function normalizeTemplatePrompt(value: string): string {
  const trimmed = value.trim()
  if (!trimmed.startsWith('{') && !trimmed.startsWith('[')) return value
  try {
    const parsed = JSON.parse(trimmed) as unknown
    const direct = findPromptText(parsed)
    return direct || structuredPromptText(parsed)
  } catch {
    return value
  }
}

function findPromptText(value: unknown): string | undefined {
  if (!value || typeof value !== 'object') return undefined
  if (Array.isArray(value)) {
    for (const item of value) { const found = findPromptText(item); if (found) return found }
    return undefined
  }
  for (const [key, item] of Object.entries(value)) {
    if (/^(prompt|text_prompt|image_prompt)$/i.test(key) && typeof item === 'string' && item.trim()) return item.trim()
  }
  for (const item of Object.values(value)) { const found = findPromptText(item); if (found) return found }
  return undefined
}

function structuredPromptText(value: unknown, depth = 0): string {
  if (value === null || value === undefined) return ''
  if (typeof value !== 'object') return String(value)
  if (Array.isArray(value)) return value.map(item => structuredPromptText(item, depth + 1)).filter(Boolean).map(item => `${'  '.repeat(depth)}- ${item}`).join('\n')
  return Object.entries(value).map(([key, item]) => {
    const label = key.replaceAll('_', ' ')
    const rendered = structuredPromptText(item, depth + 1)
    if (!rendered) return ''
    return item && typeof item === 'object' ? `${'  '.repeat(depth)}${label}:\n${rendered}` : `${'  '.repeat(depth)}${label}: ${rendered}`
  }).filter(Boolean).join('\n')
}

function startMutedPlayback(node: HTMLVideoElement | null) {
  if (!node) return
  node.defaultMuted = true
  node.muted = true
  if (!node.paused) return
  try {
    const playback = node.play?.()
    if (playback !== undefined && typeof playback.catch === 'function') void playback.catch(() => {})
  } catch {
    // 测试环境和部分宿主没有媒体播放实现，自动播放属性仍然生效。
  }
}

function TemplatePreview({ item, index, playOnHover = false }: { item: DesignCatalogItem; index: number; playOnHover?: boolean }) {
  const [hovered, setHovered] = useState(false)
  const [videoFailed, setVideoFailed] = useState(false)
  const image = useDesignMedia(item.previewUrl)
  const video = useDesignMedia(item.previewVideoUrl)
  return <span className="design-example-preview" data-variant={index % 6}
    onMouseEnter={() => { if (playOnHover && !window.matchMedia?.('(prefers-reduced-motion: reduce)').matches) setHovered(true) }}
    onMouseLeave={() => setHovered(false)}>
    {image.src && !image.failed
      ? <img src={image.src} alt="" loading="lazy" onError={image.retry} />
      : <span className="design-example-mock" aria-hidden="true"><i /><i /><i /></span>}
    {playOnHover && hovered && video.src && !videoFailed &&
      <video aria-hidden="true" muted autoPlay loop playsInline preload="auto" poster={image.src} src={video.src} ref={startMutedPlayback} onLoadedData={event => startMutedPlayback(event.currentTarget)} onError={() => { video.retry(); setVideoFailed(true) }} />}
  </span>
}

