/**
 * [INPUT]: 依赖设计目录、媒体 token、界面文案、共享图标、共用搜索框与 Spinner。
 * [OUTPUT]: 提供设计资源选择器、风格建议与任务类别到风格范围的映射；面板从共用搜索框开始，未定类型时展示全部风格。
 * [POS]: sessions 的设计配置入口；窄输入栏未选择时使用图标，已选资源保留预览，完整名称保留在提示和可访问名称中。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
import { useEffect, useLayoutEffect, useRef, useState, type CSSProperties } from 'react'
import { createPortal } from 'react-dom'
import { useTranslation } from 'react-i18next'
import { HugeiconsIcon } from '@hugeicons/react'
import { Tooltip, TooltipContent, TooltipTrigger } from '@monkeyai/ui/components/tooltip'
import { Spinner } from '@monkeyai/ui/components/spinner'
import { Layers01Icon, PaintBoardIcon } from '@hugeicons/core-free-icons'
import { PickerSearchInput } from '@/shared/ui/PickerSearchInput'
import type { DesignCatalog, DesignCatalogItem, DesignCatalogRequest } from '@monkeyai/protocol'
import { SYSTEM_CATEGORY_ZH, SYSTEM_NAME_ZH } from './design-system-zh'
import { useSessions } from './store'
import { useDesignMedia } from './design-resource-media'
import { designResourceFailure, designResourceFailureKey } from './design-resource-error'
import './design-resource-picker.css'

type Resource = 'style' | 'design-system'

const STYLE_CONTEXTS = ['deck', 'document', 'image', 'prototype', 'video'] as const
type StyleContext = typeof STYLE_CONTEXTS[number]

const STYLE_TYPE_LABELS: Record<StyleContext, { zh: string; en: string; aliases: string[] }> = {
  deck: { zh: '演示文稿', en: 'Deck', aliases: ['演示', '幻灯片', 'ppt', 'pptx', 'deck', 'slide'] },
  document: { zh: '文档', en: 'Document', aliases: ['document', 'doc'] },
  image: { zh: '图像', en: 'Image', aliases: ['图片', '海报', 'image', 'poster'] },
  prototype: { zh: '网页原型', en: 'Prototype', aliases: ['原型', '网页', 'prototype'] },
  video: { zh: '视频', en: 'Video', aliases: ['video'] },
}

export function styleContextForPrimary(primary?: string): StyleContext | undefined {
  if (primary === 'pptx' || primary === 'slide_deck') return 'deck'
  if (primary === 'poster' || primary === 'image' || primary === 'logo') return 'image'
  if (primary === 'prototype') return 'prototype'
  if (primary === 'video') return 'video'
  return undefined
}

function styleTypeOf(query: string): StyleContext | undefined {
  const normalized = query.trim().toLocaleLowerCase()
  if (normalized.length < 2) return undefined
  return STYLE_CONTEXTS.find(context => {
    const label = STYLE_TYPE_LABELS[context]
    return [label.zh, label.en, context, ...label.aliases].some(alias => {
      const value = alias.toLocaleLowerCase()
      return value === normalized || value.includes(normalized) || normalized.includes(value)
    })
  })
}

async function loadPickerItems(load: (params?: DesignCatalogRequest) => Promise<DesignCatalog>, resource: Resource): Promise<{ items: DesignCatalogItem[]; error: string }> {
  if (resource === 'design-system') {
    const result = await load({ resource: 'design-system' })
    return { items: result.designSystems, error: result.error ?? '' }
  }
  // 一次取齐再在本地按类型和搜索词筛选。不要把中文类型词交给服务端，否则「演示文稿」会搜空。
  const results = await Promise.all(STYLE_CONTEXTS.map(context => load({ designType: 'prototype', resource: 'style', context })))
  const seen = new Set<string>()
  const styles = results.flatMap(result => result.styles ?? []).filter(item => seen.has(item.ref.id) ? false : (seen.add(item.ref.id), true))
  return { items: styles, error: styles.length ? '' : results.map(result => result.error).find(Boolean) ?? '' }
}

function StyleThumb({ item }: { item: DesignCatalogItem }) {
  const media = useDesignMedia(item.previewUrl)
  if (!media.src || media.failed) return <span className="design-resource-thumb" aria-hidden="true" />
  return <img className="design-resource-thumb" src={media.src} alt="" onError={media.retry} />
}

function SelectedStylePreview({ item }: { item: DesignCatalogItem }) {
  const media = useDesignMedia(item.previewUrl)
  if (!media.src || media.failed) return null
  return <img className="design-resource-selected-preview" src={media.src} alt="" onError={media.retry} />
}

const STYLE_TITLE_ZH: Record<string, string> = {
  'deck-academic-research': '学术研究', 'deck-bento': '便当模块', 'deck-bold-storytelling': '大胆叙事', 'deck-cinematic-dark': '电影暗调', 'deck-clay-3d': '黏土立体', 'deck-data-briefing': '数据简报', 'deck-editorial-narrative': '编辑叙事', 'deck-education-lesson': '教学课件', 'deck-experimental-grid': '实验网格', 'deck-formal-corporate': '正式企业', 'deck-mono-terminal': '单色终端', 'deck-neon-cyber': '霓虹赛博', 'deck-organic-natural': '自然有机', 'deck-photojournal': '纪实摄影', 'deck-pixel-arcade': '像素街机', 'deck-premium-pitch': '高端提案', 'deck-product-keynote': '产品主题', 'deck-retro-pop': '复古波普', 'deck-sketchbook': '速写本', 'deck-skeuomorphic': '拟物', 'deck-soft-glass': '柔和玻璃', 'deck-soft-gradient': '柔和渐变', 'deck-swiss-minimal': '瑞士极简', 'deck-tech-futurist': '科技未来', 'deck-warm-workshop': '温暖工坊',
  'document-academic-paper': '学术论文', 'document-creator-eguide': '创作者手册', 'document-data-briefing': '数据简报', 'document-docs-reference': '文档参考', 'document-editorial-article': '编辑文章', 'document-formal-report': '正式报告', 'document-legal-policy': '法律政策', 'document-lesson-workbook': '课程练习', 'document-monochrome-manual': '单色手册', 'document-research-notebook': '研究笔记', 'document-swiss-minimal': '瑞士极简',
  'image-black-white-film': '黑白胶片', 'image-chrome-3d': '铬金属立体', 'image-illustration-soft': '柔和插画', 'image-image-cinematic': '电影图像', 'image-image-clay-3d': '黏土图像', 'image-image-neo-brutalist': '新野兽派', 'image-image-organic-natural': '自然图像', 'image-image-pixel-arcade': '像素街机', 'image-image-surreal-collage': '超现实拼贴', 'image-ink-line': '墨线', 'image-photo-editorial': '编辑摄影', 'image-poster-bold-typography': '粗体海报', 'image-poster-cinematic-dark': '电影暗调海报', 'image-poster-clay-3d': '黏土海报', 'image-poster-editorial-newsprint': '报纸印刷', 'image-poster-neon-cyber': '霓虹海报', 'image-poster-organic-natural': '自然海报', 'image-poster-retro-pop': '复古波普海报', 'image-poster-swiss-minimal': '瑞士极简海报', 'image-product-photography': '产品摄影', 'image-risograph-print': '孔版印刷', 'image-watercolor': '水彩',
  'prototype-aurora-dark': '极光暗色', 'prototype-brand-landing': '品牌落地页', 'prototype-cinematic-dark': '电影暗调', 'prototype-content-led-product': '内容型产品', 'prototype-dense-utility': '高密度工具', 'prototype-editorial-print': '编辑印刷', 'prototype-experimental-interface': '实验界面', 'prototype-expressive-consumer': '表现力消费', 'prototype-friendly-service': '友好服务', 'prototype-isometric': '等距', 'prototype-marketplace': '市集', 'prototype-mobile-native': '移动原生', 'prototype-monochrome-terminal': '单色终端', 'prototype-neo-brutalist': '新野兽派', 'prototype-organic-natural': '自然有机', 'prototype-paper-craft': '纸艺', 'prototype-photojournal': '纪实', 'prototype-premium-commerce': '高端商业', 'prototype-quiet-saas': '安静 SaaS', 'prototype-retro-pop': '复古波普', 'prototype-social-community': '社交社区', 'prototype-soft-glass': '柔和玻璃', 'prototype-spatial-3d': '空间立体', 'prototype-swiss-minimal': '瑞士极简', 'prototype-tech-futurist': '科技未来', 'prototype-y2k-chrome': 'Y2K 铬金属',
  'video-chrome-3d': '铬金属立体', 'video-data-drift': '数据漂移', 'video-deconstructed': '解构', 'video-folk-frequency': '民俗频率', 'video-kinetic-type': '动态字体', 'video-maximalist-type': '极繁字体', 'video-paper-stopmotion': '纸片定格', 'video-product-demo': '产品演示', 'video-shadow-cut': '阴影剪影', 'video-soft-signal': '柔和信号', 'video-swiss-pulse': '瑞士脉冲', 'video-velvet-standard': '天鹅绒',
}

function localizedResource(item: DesignCatalogItem, resource: Resource, language: string, designType: 'prototype' | 'slide_deck' = 'prototype') {
  if (resource !== 'style') {
    if (!language.startsWith('zh')) return { name: item.name, description: item.category || item.description }
    return { name: SYSTEM_NAME_ZH[item.ref.id] ?? item.name, description: SYSTEM_CATEGORY_ZH[item.category ?? ''] ?? item.category ?? item.description }
  }
  if (!language.startsWith('zh')) return { name: item.name, description: item.description }
  const name = STYLE_TITLE_ZH[item.ref.id] ?? item.name
  const use = ({ deck: '演示文稿', document: '文档', image: '图像', video: '视频', prototype: '网页原型' } as Record<string, string>)[item.context ?? ''] ?? (designType === 'slide_deck' ? '演示文稿' : '网页原型')
  return { name, description: resource === 'style' || resource === 'design-system' ? use : item.description }
}

export function DesignStyleSuggestions({ request, designType = 'prototype', onSelect }: { request: string; designType?: 'prototype' | 'slide_deck'; onSelect(item: DesignCatalogItem): void }) {
  const load = useSessions(state => state.designCatalog)
  const { i18n, t } = useTranslation()
  const [suggestions, setSuggestions] = useState<DesignCatalogItem[]>([])
  const [batch, setBatch] = useState(0)
  useEffect(() => {
    setBatch(0)
    let active = true
    void load({ resource: 'style', designType, context: designType === 'slide_deck' ? 'deck' : 'prototype' }).then(result => {
      if (!active) return
      const terms = request.toLocaleLowerCase().split(/[^\p{L}\p{N}]+/u).filter(term => term.length > 2)
      const tags = [
        [/极简|简洁|minimal/i, 'minimal'], [/商务|专业|企业|business/i, 'business'],
        [/创意|活泼|creative/i, 'creative'], [/杂志|编辑|editorial/i, 'editorial'],
        [/深色|暗色|dark/i, 'dark'], [/科技|数据|dashboard|后台/i, 'dashboard'],
      ].flatMap(([pattern, keyword]) => (pattern as RegExp).test(request) ? [keyword as string] : [])
      setSuggestions([...(result.styles ?? [])].sort((a, b) => {
        const score = (item: DesignCatalogItem) => {
          const text = `${item.name} ${item.description} ${item.category}`.toLocaleLowerCase()
          return tags.reduce((total, tag) => total + (text.includes(tag) ? 3 : 0), 0) + terms.reduce((total, term) => total + (text.includes(term) ? 1 : 0), 0)
        }
        return score(b) - score(a)
      }).slice(0, 30))
    }).catch(() => { if (active) setSuggestions([]) })
    return () => { active = false }
  }, [designType, load, request])
  return <>
    <div className="design-style-suggestions">{suggestions.slice(batch * 3, batch * 3 + 3).map(item => {
      const display = localizedResource(item, 'style', i18n.language, designType)
      return <button type="button" key={item.ref.id} onClick={() => onSelect(item)}>
        <StyleThumb item={item} />
        <strong>{display.name}</strong><small>{display.description}</small>
      </button>
    })}</div>
    {suggestions.length > 3 && <button type="button" className="design-style-suggestions-next" onClick={() => setBatch(value => (value + 1) % Math.ceil(suggestions.length / 3))}>{t('design.styleCard.nextBatch')}</button>}
  </>
}

export function DesignResourcePicker({ resource, selected, disabled, compact = false, context, onSelect }: {
  resource: Resource
  selected?: DesignCatalogItem | null
  disabled?: boolean
  compact?: boolean
  context?: StyleContext
  onSelect(item: DesignCatalogItem | null): void
}) {
  const [open, setOpen] = useState(false)
  const pickerRef = useRef<HTMLDivElement>(null)
  const panelRef = useRef<HTMLDivElement>(null)
  const [panelStyle, setPanelStyle] = useState<CSSProperties>()
  const [query, setQuery] = useState('')
  const [typeFilter, setTypeFilter] = useState<StyleContext | ''>(context ?? '')
  const [items, setItems] = useState<DesignCatalogItem[]>([])
  const [error, setError] = useState('')
  const [loading, setLoading] = useState(false)
  const [resolvedSystem, setResolvedSystem] = useState<DesignCatalogItem | null>(null)
  const load = useSessions(state => state.designCatalog)
  const { t, i18n } = useTranslation()
  const label = t(resource === 'style' ? 'design.resource.style' : 'design.resource.system')
  const selectedId = selected?.ref.id
  const effectiveSelected = resource === 'design-system' && resolvedSystem?.ref.id === selectedId ? resolvedSystem : selected
  const displayItem = (item: DesignCatalogItem) => localizedResource(item, resource, i18n.language)
  const selectedDisplay = effectiveSelected ? displayItem(effectiveSelected) : null
  const queryType = styleTypeOf(query)
  const activeType = queryType ?? typeFilter
  const visible = items.filter(item => {
    if (resource === 'style' && activeType && item.context !== activeType) return false
    if (!query.trim() || (resource === 'style' && queryType)) return true
    const display = displayItem(item)
    const typeLabel = item.context && item.context in STYLE_TYPE_LABELS ? STYLE_TYPE_LABELS[item.context as StyleContext] : undefined
    return `${item.name} ${item.description} ${item.category ?? ''} ${display.name} ${display.description} ${typeLabel?.zh ?? ''} ${typeLabel?.en ?? ''}`.toLocaleLowerCase().includes(query.trim().toLocaleLowerCase())
  })
  useEffect(() => { setTypeFilter(context ?? '') }, [context])
  useEffect(() => {
    if (resource !== 'design-system' || !selected) {
      setResolvedSystem(null)
      return
    }
    let active = true
    void load({ resource: 'design-system' }).then(result => {
      if (active) setResolvedSystem(result.designSystems.find(item => item.ref.id === selectedId) ?? null)
    }).catch(() => { if (active) setResolvedSystem(null) })
    return () => { active = false }
  }, [resource, selectedId, load])
  useEffect(() => {
    if (!open) return
    const onPointerDown = (event: PointerEvent) => {
      if (event.target instanceof Node && !pickerRef.current?.contains(event.target) && !panelRef.current?.contains(event.target)) setOpen(false)
    }
    const onEscape = (event: KeyboardEvent) => { if (event.key === 'Escape') setOpen(false) }
    document.addEventListener('pointerdown', onPointerDown)
    document.addEventListener('keydown', onEscape)
    return () => { document.removeEventListener('pointerdown', onPointerDown); document.removeEventListener('keydown', onEscape) }
  }, [open])
  useLayoutEffect(() => {
    if (!open) return
    const trigger = pickerRef.current?.querySelector('.design-resource-trigger')
    if (!trigger) return
    const place = () => {
      const rect = trigger.getBoundingClientRect()
      const margin = 12
      const width = Math.min(440, window.innerWidth - margin * 2)
      const left = Math.max(margin, Math.min(rect.left, window.innerWidth - width - margin))
      const available = Math.max(220, rect.top - margin - 8)
      setPanelStyle({ position: 'fixed', left, width, bottom: window.innerHeight - rect.top + 8, maxHeight: Math.min(available, 420), zIndex: 80 })
    }
    place()
    window.addEventListener('resize', place)
    window.addEventListener('scroll', place, true)
    return () => {
      window.removeEventListener('resize', place)
      window.removeEventListener('scroll', place, true)
    }
  }, [open])
  useEffect(() => {
    if (!open) return
    let active = true
    const timer = setTimeout(() => {
      setLoading(true)
      void loadPickerItems(load, resource).then(result => {
        if (!active) return
        setItems(result.items)
        setError(result.error)
        setLoading(false)
      }, reason => {
        if (!active) return
        setError(reason instanceof Error ? reason.message : String(reason))
        setLoading(false)
      })
    }, 0)
    return () => { active = false; clearTimeout(timer) }
  }, [open, resource, load])
  const hint = selectedDisplay ? `${label}：${selectedDisplay.name}` : label
  return <div className="design-resource-picker" ref={pickerRef} data-compact={compact || undefined} data-selected={Boolean(effectiveSelected) || undefined}>
    <Tooltip>
    <TooltipTrigger render={<button type="button" className="design-resource-trigger" disabled={disabled} aria-expanded={open} aria-label={hint} onClick={() => setOpen(value => !value)} />}>
      {compact && <HugeiconsIcon icon={resource === 'style' ? PaintBoardIcon : Layers01Icon} size={14} strokeWidth={1.6} className="design-resource-compact-icon" aria-hidden="true" />}
      <span className="design-resource-summary">{effectiveSelected ? resource === 'design-system' && effectiveSelected.colors?.length ? <span className="design-resource-selected-colors" aria-hidden="true">{effectiveSelected.colors.slice(0, 4).map(color => <i key={color} style={{ backgroundColor: color }} />)}</span> : resource === 'style' ? <SelectedStylePreview item={effectiveSelected} /> : <span className="design-resource-selected-label">{selectedDisplay?.name && selectedDisplay.name !== effectiveSelected.ref.id ? selectedDisplay.name : label}</span> : label}</span>
      {compact && <span className="design-resource-chevron" aria-hidden="true" />}
    </TooltipTrigger>
    <TooltipContent side="top" align="start" sideOffset={8} className="composer-tooltip">{hint}</TooltipContent>
    </Tooltip>
    {open && createPortal(<div ref={panelRef} className="design-resource-panel" data-resource={resource} style={panelStyle} role="dialog" aria-label={t('design.resource.choose', { label })}>
      <PickerSearchInput aria-label={t('design.resource.search', { label })} placeholder={t('design.resource.search', { label })} value={query} onChange={event => setQuery(event.target.value)} />
      {resource === 'style' && <div className="design-resource-types" role="group" aria-label={label}>
        <button type="button" aria-pressed={!queryType && !typeFilter} onClick={() => { setTypeFilter(''); setQuery('') }}>全部</button>
        {STYLE_CONTEXTS.map(item => <button type="button" key={item} aria-pressed={activeType === item} onClick={() => { setTypeFilter(item); setQuery('') }}>{i18n.language.startsWith('zh') ? STYLE_TYPE_LABELS[item].zh : STYLE_TYPE_LABELS[item].en}</button>)}
      </div>}
      <div className="design-resource-list" data-columns="2" data-kind={resource}>
        {loading ? <div className="col-span-full flex justify-center py-4 text-muted-foreground"><Spinner aria-label={t('design.resource.loading')} /></div> : error ? <><p role="alert">{t('design.resourcesUnavailable', { reason: t(designResourceFailureKey(designResourceFailure(error))) })}</p>{designResourceFailure(error).detail && <p className="text-xs opacity-60">{designResourceFailure(error).detail}</p>}</> : visible.length === 0 ? <p>{t('design.resource.noMatches', { label })}</p> : visible.map(item => {
          const display = displayItem(item)
          return <button type="button" key={item.ref.id} className="design-resource-item" aria-pressed={selected?.ref.id === item.ref.id} onClick={() => { onSelect(item); setOpen(false) }}>
            {resource === 'style' ? <StyleThumb item={item} /> : <div className="design-resource-palette" aria-hidden="true">{(item.colors ?? []).slice(0, 6).map(color => <i key={color} style={{ backgroundColor: color }} />)}</div>}
            <span><strong>{display.name}</strong><small>{display.description}</small></span>
          </button>
        })}
      </div>
      {selected && <button type="button" className="design-resource-clear" onPointerDown={event => { event.preventDefault(); event.stopPropagation(); onSelect(null); setOpen(false) }}>{t('design.resource.clear', { label })}</button>}
    </div>, document.body)}
  </div>
}
