import { useEffect, useId, useState } from 'react'
import { ColorField } from '@/shared/ui/ColorField'
import { ExpandableIconButton } from '@/shared/ui/ExpandableIconButton'
import { CANVAS_COOL, CANVAS_EXTRA_COLORS, CANVAS_WARM, resolvedCanvasColor, type CanvasAppearance, type CanvasPattern, type CanvasTone } from './canvas-appearance'

const patterns: Array<{ id: CanvasPattern; label: string }> = [
  { id: 'dots', label: '点阵' },
  { id: 'grid', label: '网格' },
  { id: 'solid', label: '纯色' },
]
const tones: Array<{ id: Exclude<CanvasTone, 'custom'>; label: string }> = [
  { id: 'default', label: '默认' },
  { id: 'warm', label: '暖灰' },
  { id: 'cool', label: '冷灰' },
]

function Check() {
  return <svg viewBox="0 0 16 16" aria-hidden="true"><path d="M3.4 8.2 6.4 11.1 12.6 4.8" /></svg>
}

export function CanvasSettingsButton({ open, onToggle }: { open: boolean; onToggle(): void }) {
  return <ExpandableIconButton label="画布设置" aria-label="画布设置" aria-pressed={open} aria-haspopup="dialog" onClick={onToggle}>
    <svg viewBox="0 0 16 16" width="16" height="16" aria-hidden="true"><rect x="2" y="2" width="5" height="5" rx="1" /><rect x="9" y="2" width="5" height="5" rx="1" /><rect x="2" y="9" width="5" height="5" rx="1" /><rect x="9" y="9" width="5" height="5" rx="1" /></svg>
  </ExpandableIconButton>
}

export function CanvasSettingsPanel({ appearance, onChange, onClose }: {
  appearance: CanvasAppearance
  onChange(next: CanvasAppearance): void
  onClose(): void
}) {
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
      <strong id={titleId}>画布设置</strong>
      <button type="button" aria-label="关闭画布设置" onClick={onClose}><svg viewBox="0 0 16 16" aria-hidden="true"><path d="M4 4 12 12M12 4 4 12" /></svg></button>
    </header>
    <div className="design-canvas-settings-section">
      <span>背景样式</span>
      <div role="radiogroup" aria-label="背景样式">
        {patterns.map(pattern => {
          const selected = appearance.pattern === pattern.id
          return <button type="button" role="radio" aria-checked={selected} key={pattern.id} className={selected ? 'is-selected' : undefined} onClick={() => onChange({ ...appearance, pattern: pattern.id })}>
            <i data-pattern={pattern.id} style={{ backgroundColor: preview }} />
            {selected && <em><Check /></em>}
            <small>{pattern.label}</small>
          </button>
        })}
      </div>
    </div>
    <div className="design-canvas-settings-section">
      <span>背景颜色</span>
      <div role="radiogroup" aria-label="背景颜色">
        {tones.map(tone => {
          const selected = appearance.tone === tone.id
          const swatch = tone.id === 'warm' ? CANVAS_WARM : tone.id === 'cool' ? CANVAS_COOL : undefined
          return <button type="button" role="radio" aria-checked={selected} key={tone.id} className={selected ? 'is-selected' : undefined} onClick={() => onChange({ pattern: appearance.pattern, tone: tone.id })}>
            <i data-tone={tone.id} style={swatch ? { backgroundColor: swatch } : undefined} />
            {selected && <em><Check /></em>}
            <small>{tone.label}</small>
          </button>
        })}
      </div>
      <button type="button" className="design-canvas-settings-more" aria-expanded={colorsOpen} aria-controls={colorsId} onClick={() => setColorsOpen(open => !open)}>
        其他颜色
        <svg viewBox="0 0 16 16" aria-hidden="true"><path d="M4 6.2 8 10.2 12 6.2" /></svg>
      </button>
      {colorsOpen && <>
        <div id={colorsId} className="design-canvas-settings-colors" role="radiogroup" aria-label="其他颜色">
          {CANVAS_EXTRA_COLORS.map(item => {
            const selected = appearance.tone === 'custom' && appearance.color?.toLowerCase() === item.color.toLowerCase()
            return <button type="button" role="radio" aria-checked={selected} className={selected ? 'is-selected' : undefined} key={item.color} onClick={() => onChange({ pattern: appearance.pattern, tone: 'custom', color: item.color })}>
              <i style={{ backgroundColor: item.color }} />
              {selected && <em><Check /></em>}
              <small>{item.label}</small>
            </button>
          })}
        </div>
        <div className={`design-canvas-settings-custom${appearance.tone === 'custom' && !extra ? ' is-selected' : ''}`}>
          <span>自定义</span>
          <ColorField label="自定义背景颜色" value={customColor} onChange={color => onChange({ pattern: appearance.pattern, tone: 'custom', color })} />
        </div>
      </>}
    </div>
  </section>
}
