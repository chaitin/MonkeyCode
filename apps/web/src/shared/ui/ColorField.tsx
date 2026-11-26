/**
 * [INPUT]: 依赖 beUI ColorPicker、界面翻译及调用方的颜色和编辑事务回调。
 * [OUTPUT]: 统一自定义选色入口；支持自定义按钮文案、实时预览、单次提交、可选透明度及顶层面板挂载。
 * [POS]: 设置、画布和媒体属性共用的调色盘，不自行持久化或改变业务保存方式。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
import { createContext, useContext, useEffect, useRef, type ComponentProps } from 'react'
import { useTranslation } from 'react-i18next'
import {
  ColorPicker, ColorPickerAlpha, ColorPickerArea, ColorPickerContent,
  ColorPickerEyeDropper, ColorPickerFields, ColorPickerHue, ColorPickerPreset,
  ColorPickerPresets, ColorPickerTrigger,
} from '@monkeyai/ui/components/color-picker'
import './color-field.css'

export const ColorFieldChangeContext = createContext<{ onBeginChange?(): void; onEndChange?(): void }>({})

const presets = ['#000000', '#ffffff', '#3478f6', '#9270e8', '#e55656', '#ed9141', '#65a65a', '#169d83']

export function ColorField({ label, value, triggerText, alpha = false, disabled = false, compact = false, portalContainer, onChange, onCommit, onBeginChange, onEndChange }: {
  label: string
  triggerText?: string
  value: string
  alpha?: boolean
  disabled?: boolean
  compact?: boolean
  portalContainer?: ComponentProps<typeof ColorPickerContent>['portalContainer']
  onChange(value: string): void
  onCommit?(value: string): void
  onBeginChange?(): void
  onEndChange?(): void
}) {
  const { t } = useTranslation()
  const transaction = useContext(ColorFieldChangeContext)
  const beginChange = onBeginChange ?? transaction.onBeginChange
  const endChange = onEndChange ?? transaction.onEndChange
  const active = useRef(false)
  const latest = useRef({ value, onCommit, onEndChange: endChange })
  latest.current = { value, onCommit, onEndChange: endChange }
  const finish = () => {
    if (!active.current) return
    active.current = false
    latest.current.onCommit?.(latest.current.value)
    latest.current.onEndChange?.()
  }
  useEffect(() => () => finish(), [])
  useEffect(() => { if (disabled) finish() }, [disabled])

  return <ColorPicker aria-label={label} value={value === 'transparent' ? '#00000000' : value} alpha={alpha} disabled={disabled} morph={false}
    className={`color-field${compact ? ' color-field-compact' : ''}`}
    onPointerDown={event => event.stopPropagation()}
    onKeyDown={event => event.stopPropagation()}
    onValueChangeStart={() => { active.current = true; beginChange?.() }}
    onValueChange={next => { latest.current.value = next; onChange(next) }}
    onValueCommit={next => { latest.current.value = next; finish() }}>
    <ColorPickerTrigger aria-label={label} title={label}>{triggerText ?? (compact ? <span className="sr-only">{label}</span> : undefined)}</ColorPickerTrigger>
    <ColorPickerContent portalContainer={portalContainer} className="color-field-panel" aria-label={label}
      onPointerDown={event => event.stopPropagation()} onWheel={event => event.stopPropagation()}
      onKeyDown={event => event.stopPropagation()}>
      <ColorPickerArea className="color-picker-area" label={t('colorPicker.area')} />
      <div className="color-field-sliders flex items-center gap-3">
        <ColorPickerEyeDropper aria-label={t('colorPicker.eyeDropper')} />
        <div className="flex min-w-0 flex-1 flex-col gap-3">
          <ColorPickerHue label={t('colorPicker.hue')} />
          {alpha && <ColorPickerAlpha label={t('colorPicker.opacity')} />}
        </div>
      </div>
      <div className="color-field-fields"><ColorPickerFields hexLabel={t('colorPicker.hex')} formatLabel={t('colorPicker.format')}
        labels={{ r: t('colorPicker.red'), g: t('colorPicker.green'), b: t('colorPicker.blue'), h: t('colorPicker.hue'), s: t('colorPicker.saturation'), l: t('colorPicker.lightness'), a: t('colorPicker.opacity') }} /></div>
      <ColorPickerPresets aria-label={t('colorPicker.presets')} className="justify-between px-0.5 pt-1">
        {presets.map(color => <ColorPickerPreset key={color} value={color} />)}
      </ColorPickerPresets>
    </ColorPickerContent>
  </ColorPicker>
}
