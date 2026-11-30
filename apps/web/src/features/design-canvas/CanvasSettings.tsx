/**
 * [INPUT]: 依赖画布外观、颜色选择器与桌面词表。
 * [OUTPUT]: 提供画布设置按钮和背景选项面板。
 * [POS]: 画布导航按当前语言呈现外观选项，并将样式 ID 和颜色值交给画布保存。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
import { useEffect, useId, useState } from 'react'
import { useTranslation } from 'react-i18next'
import { ColorField } from '@/shared/ui/ColorField'
import { ExpandableIconButton } from '@/shared/ui/ExpandableIconButton'
import { CANVAS_COOL, CANVAS_EXTRA_COLORS, CANVAS_WARM, resolvedCanvasColor, type CanvasAppearance } from './canvas-appearance'

const patterns = ['dots', 'grid', 'solid'] as const
const tones = ['default', 'warm', 'cool'] as const

function Check() {
  return <svg viewBox="0 0 16 16" aria-hidden="true"><path d="M3.4 8.2 6.4 11.1 12.6 4.8" /></svg>
}

export function CanvasSettingsButton({ open, onToggle }: { open: boolean; onToggle(): void }) {
  const { t } = useTranslation()
  return <ExpandableIconButton label={t('canvasView.settings')} aria-label={t('canvasView.settings')} aria-pressed={open} aria-haspopup="dialog" onClick={onToggle}>
    <svg viewBox="0 0 16 16" width="16" height="16" aria-hidden="true"><rect x="2" y="2" width="5" height="5" rx="1" /><rect x="9" y="2" width="5" height="5" rx="1" /><rect x="2" y="9" width="5" height="5" rx="1" /><rect x="9" y="9" width="5" height="5" rx="1" /></svg>
  </ExpandableIconButton>
}

export function CanvasSettingsPanel({ appearance, onChange, onClose }: {
  appearance: CanvasAppearance
  onChange(next: CanvasAppearance): void
  onClose(): void
}) {
  const { t } = useTranslation()
  const titleId = useId()
  const colorsId = useId()
  const [colorsOpen, setColorsOpen] = useState(false)
  const preview = resolvedCanvasColor(appearance) ?? 'var(--canvas-default-bg)'
  const customColor = appearance.color ?? resolvedCanvasColor(appearance) ?? CANVAS_WARM
  const extra = CANVAS_EXTRA_COLORS.find(item => item.color.toLowerCase() === appearance.color?.toLowerCase())

  useEffect(() => {
    const onKey = (event: KeyboardEvent) => { if (event.key === 'Escape' && !event.defaultPrevented) onClose() }
    const onPointer = (event: PointerEvent) => {
      const target = event.target instanceof Element ? event.target : event.target instanceof Node ? event.target.parentElement : null
      if (target?.closest('.design-canvas-navigation, .color-picker-positioner')) return
      onClose()
    }
    document.addEventListener('keydown', onKey)
    // 画布会在冒泡阶段截住 pointerdown，所以必须在捕获阶段监听外部点击。
    document.addEventListener('pointerdown', onPointer, true)
    return () => {
      document.removeEventListener('keydown', onKey)
      document.removeEventListener('pointerdown', onPointer, true)
    }
  }, [onClose])

  return <section className="design-canvas-settings" role="dialog" aria-labelledby={titleId}>
    <header>
      <strong id={titleId}>{t('canvasView.settings')}</strong>
      <button type="button" aria-label={t('canvasView.closeSettings')} onClick={onClose}><svg viewBox="0 0 16 16" aria-hidden="true"><path d="M4 4 12 12M12 4 4 12" /></svg></button>
    </header>
    <div className="design-canvas-settings-section">
      <span>{t('canvasView.pattern')}</span>
      <div role="radiogroup" aria-label={t('canvasView.pattern')}>
        {patterns.map(pattern => {
          const selected = appearance.pattern === pattern
          return <button type="button" role="radio" aria-checked={selected} key={pattern} className={selected ? 'is-selected' : undefined} onClick={() => onChange({ ...appearance, pattern })}>
            <i data-pattern={pattern} style={{ backgroundColor: preview }} />
            {selected && <em><Check /></em>}
            <small>{t(`canvasView.${pattern}`)}</small>
          </button>
        })}
      </div>
    </div>
    <div className="design-canvas-settings-section">
      <span>{t('canvasView.tone')}</span>
      <div role="radiogroup" aria-label={t('canvasView.tone')}>
        {tones.map(tone => {
          const selected = appearance.tone === tone
          const swatch = tone === 'warm' ? CANVAS_WARM : tone === 'cool' ? CANVAS_COOL : undefined
          return <button type="button" role="radio" aria-checked={selected} key={tone} className={selected ? 'is-selected' : undefined} onClick={() => onChange({ pattern: appearance.pattern, tone })}>
            <i data-tone={tone} style={swatch ? { backgroundColor: swatch } : undefined} />
            {selected && <em><Check /></em>}
            <small>{t(`canvasView.${tone}`)}</small>
          </button>
        })}
      </div>
      <button type="button" className="design-canvas-settings-more" aria-expanded={colorsOpen} aria-controls={colorsId} onClick={() => setColorsOpen(open => !open)}>
        {t('canvasView.more')}
        <svg viewBox="0 0 16 16" aria-hidden="true"><path d="M4 6.2 8 10.2 12 6.2" /></svg>
      </button>
      {colorsOpen && <>
        <div id={colorsId} className="design-canvas-settings-colors" role="radiogroup" aria-label={t('canvasView.more')}>
          {CANVAS_EXTRA_COLORS.map(item => {
            const selected = appearance.tone === 'custom' && appearance.color?.toLowerCase() === item.color.toLowerCase()
            return <button type="button" role="radio" aria-checked={selected} className={selected ? 'is-selected' : undefined} key={item.color} onClick={() => onChange({ pattern: appearance.pattern, tone: 'custom', color: item.color })}>
              <i style={{ backgroundColor: item.color }} />
              {selected && <em><Check /></em>}
              <small>{t(`canvasView.${item.id}`)}</small>
            </button>
          })}
        </div>
        <div className={`design-canvas-settings-custom${appearance.tone === 'custom' && !extra ? ' is-selected' : ''}`}>
          <span>{t('canvasView.custom')}</span>
          <ColorField label={t('canvasView.customTone')} value={customColor} onChange={color => onChange({ pattern: appearance.pattern, tone: 'custom', color })} />
        </div>
      </>}
    </div>
  </section>
}
