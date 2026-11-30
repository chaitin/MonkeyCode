/**
 * [INPUT]: 接收效果参数的数值范围、步长、单位、读屏名称和当前界面语言。
 * [OUTPUT]: 提供原值提交与本地化读数的效果滑杆。
 * [POS]: 画中画、色键和蒙版共用此控件，坐标轴始终向右递增。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
import { useTranslation } from 'react-i18next'

interface Props {
  label: string
  accessibleLabel?: string
  value: number
  min: number
  max: number
  step?: number
  unit?: 'px' | '%'
  disabled: boolean
  onChange(value: number): void
}

export function MediaProjectEffectRange({ label, accessibleLabel, value, min, max, step = .01, unit, disabled, onChange }: Props) {
  const { t, i18n } = useTranslation()
  const number = value.toLocaleString(i18n.language, { maximumFractionDigits: 2 })
  const display = unit === '%' ? (value / 100).toLocaleString(i18n.language, { style: 'percent', maximumFractionDigits: 2 })
    : unit === 'px' ? t('mediaInspector.fx.pixels', { value: number }) : number
  return <label className="media-project-pip-range">
    <span><span>{label}</span><output><bdi>{display}</bdi></output></span>
    <input type="range" aria-label={accessibleLabel ?? label} aria-valuetext={display} dir="ltr" min={min} max={max} step={step} value={value} disabled={disabled} onChange={event => onChange(Number(event.target.value))} />
  </label>
}
