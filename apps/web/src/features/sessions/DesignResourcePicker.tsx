import { useEffect, useRef, useState } from 'react'
import { useTranslation } from 'react-i18next'
import type { DesignCatalogItem } from '@monkeyai/protocol'
import { useSessions } from './store'
import './design-resource-picker.css'

type Resource = 'style' | 'design-system'

const DESIGN_NAME_ZH: Record<string, string> = {
  'academic': '学术', 'research': '研究', 'bento': '便当', 'modular': '模块化', 'bold': '大胆', 'storytelling': '叙事', 'cinematic': '电影感', 'dark': '暗色', 'clay': '黏土', 'data': '数据', 'briefing': '简报', 'editorial': '编辑', 'narrative': '叙事', 'education': '教育', 'lesson': '课程', 'experimental': '实验', 'grid': '网格', 'formal': '正式', 'corporate': '企业', 'mono': '单色', 'terminal': '终端', 'neon': '霓虹', 'cyber': '赛博', 'organic': '自然', 'natural': '自然', 'photo': '摄影', 'journal': '纪实', 'pixel': '像素', 'arcade': '街机', 'premium': '高端', 'pitch': '提案', 'product': '产品', 'keynote': '主题演讲', 'retro': '复古', 'pop': '波普', 'sketchbook': '速写本', 'soft': '柔和', 'glass': '玻璃', 'gradient': '渐变', 'swiss': '瑞士', 'minimal': '极简', 'tech': '科技', 'futurist': '未来感', 'warm': '暖调', 'workshop': '工作坊', 'brand': '品牌', 'landing': '落地页', 'content': '内容', 'dense': '高密度', 'utility': '实用', 'interface': '界面', 'expressive': '表现力', 'friendly': '友好', 'service': '服务', 'marketplace': '商城', 'mobile': '移动端', 'native': '原生', 'neo': '新野兽派', 'brutalist': '野兽派', 'paper': '纸张', 'craft': '手作', 'social': '社交', 'community': '社区', 'quiet': '安静', 'saas': 'SaaS', 'spatial': '空间', 'y2k': 'Y2K', 'chrome': '铬金属', 'watercolor': '水彩', 'ink': '墨线', 'line': '线稿', 'illustration': '插画', 'surreal': '超现实', 'collage': '拼贴', 'photography': '摄影', 'risograph': '孔版印刷', '3d': '3D', 'image': '图像', 'poster': '海报', 'typography': '字体排版', 'newsprint': '报纸印刷', 'black': '黑白', 'white': '白', 'film': '胶片', 'isometric': '等距', 'aurora': '极光', 'consumer': '消费端', 'commerce': '商业', 'futuristic': '未来感', 'modern': '现代', 'clean': '清爽', 'colorful': '多彩', 'creative': '创意', 'professional': '专业', 'dashboard': '仪表盘', 'trading': '交易', 'mission': '任务', 'control': '控制台', 'unique': '独特', 'themed': '主题', 'ecommerce': '电商', 'retail': '零售', 'system': '系统', 'design': '设计', 'application': '应用', 'neutral': '中性', 'default': '默认', 'sleek': '利落', 'spacious': '宽敞', 'elegant': '优雅', 'luxury': '奢华', 'playful': '活泼', 'vibrant': '鲜明', 'vintage': '复古', 'dramatic': '戏剧化', 'fantasy': '幻想', 'energetic': '活力', 'contemporary': '当代', 'artistic': '艺术', 'refined': '精致', 'simple': '简洁', 'flat': '扁平', 'doodle': '涂鸦', 'dithered': '抖动', 'kinetic': '动态', 'maximalist': '极繁', 'shadow': '阴影', 'signal': '信号', 'velvet': '天鹅绒', 'deconstructed': '解构', 'drift': '漂移', 'pulse': '脉冲', 'folk': '民俗', 'frequency': '频率', 'demo': '演示', 'photojournal': '纪实摄影', 'xiaohongshu': '小红书', 'wechat': '微信', 'urdu': '乌尔都语', 'kami': '纸', 'open': '开放', 'code': '代码', 'browser': '浏览器', 'store': '商店', 'app': '应用', 'ui': '界面', 'cloudflare': 'Cloudflare', 'kumo': 'Kumo', 'linear': 'Linear', 'apple': 'Apple', 'github': 'GitHub', 'figma': 'Figma', 'notion': 'Notion', 'cursor': 'Cursor', 'canva': 'Canva', 'shadcn': 'Shadcn', 'openai': 'OpenAI', 'anthropic': 'Anthropic', 'ai': 'AI', 'mini': 'Mini', 'max': 'Max', 'superhuman': 'Superhuman', 'wise': 'Wise', 'stripe': 'Stripe', 'shopify': 'Shopify', 'spotify': 'Spotify', 'discord': 'Discord', 'adobe': 'Adobe', 'material': 'Material'
}

function localizedResource(item: DesignCatalogItem, resource: Resource, language: string, designType: 'prototype' | 'slide_deck' = 'prototype') {
  if (!language.startsWith('zh')) return { name: item.name, description: item.description }
  const name = item.name.split(/([\s-]+)/).map(part => DESIGN_NAME_ZH[part.toLowerCase()] ?? part).join('')
  const description = resource === 'style'
    ? `用于${designType === 'slide_deck' ? '演示文稿' : '网页原型'}的「${name}」视觉风格，提供统一的排版、色彩与构图方向。`
    : `「${name}」设计系统，包含设计指导、设计令牌与组件规范。`
  return { name, description }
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
        {item.previewUrl && <img src={`/design-styles/${item.ref.id}.webp`} alt="" loading="lazy" />}
        <strong>{display.name}</strong><small>{display.description}</small>
      </button>
    })}</div>
    {suggestions.length > 3 && <button type="button" className="design-style-suggestions-next" onClick={() => setBatch(value => (value + 1) % Math.ceil(suggestions.length / 3))}>{t('design.styleCard.nextBatch')}</button>}
  </>
}

export function DesignResourcePicker({ resource, selected, disabled, compact = false, onSelect }: {
  resource: Resource
  selected?: DesignCatalogItem | null
  disabled?: boolean
  compact?: boolean
  onSelect(item: DesignCatalogItem | null): void
}) {
  const [open, setOpen] = useState(false)
  const pickerRef = useRef<HTMLDivElement>(null)
  const [query, setQuery] = useState('')
  const [items, setItems] = useState<DesignCatalogItem[]>([])
  const [error, setError] = useState('')
  const [loading, setLoading] = useState(false)
  const load = useSessions(state => state.designCatalog)
  const { t, i18n } = useTranslation()
  const label = t(resource === 'style' ? 'design.resource.style' : 'design.resource.system')
  const displayItem = (item: DesignCatalogItem) => localizedResource(item, resource, i18n.language)
  const selectedDisplay = selected ? displayItem(selected) : null
  useEffect(() => {
    if (!open) return
    const onPointerDown = (event: PointerEvent) => {
      if (event.target instanceof Node && !pickerRef.current?.contains(event.target)) setOpen(false)
    }
    const onEscape = (event: KeyboardEvent) => { if (event.key === 'Escape') setOpen(false) }
    document.addEventListener('pointerdown', onPointerDown)
    document.addEventListener('keydown', onEscape)
    return () => { document.removeEventListener('pointerdown', onPointerDown); document.removeEventListener('keydown', onEscape) }
  }, [open])
  useEffect(() => {
    if (!open) return
    let active = true
    const timer = setTimeout(() => {
      setLoading(true)
      void load({ designType: 'prototype', resource, query, context: 'prototype' }).then(result => {
        if (!active) return
        const next = resource === 'style' ? result.styles ?? [] : result.designSystems
        setItems(next)
        setError(result.error ?? '')
        setLoading(false)
      }, reason => {
        if (!active) return
        setError(reason instanceof Error ? reason.message : String(reason))
        setLoading(false)
      })
    }, query ? 250 : 0)
    return () => { active = false; clearTimeout(timer) }
  }, [open, query, resource, load])
  return <div className="design-resource-picker" ref={pickerRef} data-compact={compact || undefined}>
    <button type="button" className="design-resource-trigger" disabled={disabled} aria-expanded={open} aria-label={selectedDisplay ? `${label}：${selectedDisplay.name}` : label} title={selectedDisplay ? `${label}：${selectedDisplay.name}` : label} onClick={() => setOpen(value => !value)}>
      {selected ? (
        selected.previewUrl ? <img className="design-resource-selected-preview" src={selected.previewUrl} alt="" /> : selected.colors?.length ? <span className="design-resource-selected-colors" aria-hidden="true">{selected.colors.slice(0, 4).map(color => <i key={color} style={{ backgroundColor: color }} />)}</span> : <span className="design-resource-selected-label">{selectedDisplay?.name && selectedDisplay.name !== selected.ref.id ? selectedDisplay.name : label}</span>
      ) : label}
      {compact && <span className="design-resource-chevron" aria-hidden="true" />}
    </button>
    {open && <div className="design-resource-panel" role="dialog" aria-label={t('design.resource.choose', { label })}>
      <div className="design-resource-heading"><strong>{label}</strong><button type="button" onClick={() => setOpen(false)} aria-label={t('design.resource.close')}>×</button></div>
      <input aria-label={t('design.resource.search', { label })} placeholder={t('design.resource.search', { label })} value={query} onChange={event => setQuery(event.target.value)} />
      <div className="design-resource-list">
        {loading ? <p>{t('design.resource.loading')}</p> : error ? <p role="alert">{error}</p> : items.length === 0 ? <p>{t('design.resource.noMatches', { label })}</p> : items.map(item => {
          const display = displayItem(item)
          return <button type="button" key={item.ref.id} className="design-resource-item" aria-pressed={selected?.ref.id === item.ref.id} onClick={() => { onSelect(item); setOpen(false) }}>
            {item.previewUrl && <img src={item.previewUrl} alt="" loading="lazy" />}
            {item.colors?.length ? <span className="design-resource-colors">{item.colors.map(color => <i key={color} style={{ backgroundColor: color }} />)}</span> : null}
            <span><strong>{display.name}</strong><small>{display.description}</small></span>
          </button>
        })}
      </div>
      {selected && <button type="button" className="design-resource-clear" onClick={() => { onSelect(null); setOpen(false) }}>{t('design.resource.clear', { label })}</button>}
    </div>}
  </div>
}
