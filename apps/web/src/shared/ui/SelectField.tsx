/**
 * [INPUT]: 依赖 @monkeyai/ui 的 Select 组件族。
 * [OUTPUT]: 导出 SelectField 与 SelectFieldOption，统一受控下拉，支持选项分组、字体预览、浮层挂载容器、局部样式与展开方向。
 * [POS]: shared/ui 的下拉入口；原生 select 的浮层由系统绘制（macOS 上是固定浅色的系统菜单），CSS 改不动，界面里的下拉一律走这里。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
import type { ComponentProps } from 'react'
import { Select, SelectContent, SelectGroup, SelectLabel, SelectItem, SelectTrigger, SelectValue } from '@monkeyai/ui/components/select'

export interface SelectFieldOption {
  value: string
  label: string
  disabled?: boolean
  group?: string
  fontFamily?: string
}

/** 受控下拉：浮层默认挂在 body，顶层面板可指定容器；配色与层级由下面的类名自带。 */
export function SelectField({ label, value, options, disabled, placeholder, autoFocus, menuClassName, portalContainer, side = 'bottom', onChange }: {
  /** 无障碍名，同时是测试与调试定位这个下拉的依据 */
  label: string
  value: string
  options: SelectFieldOption[]
  disabled?: boolean
  placeholder?: string
  autoFocus?: boolean
  /** 浮层在 portal 中，局部尺寸与滚动规则需直接附着在浮层上。 */
  menuClassName?: string
  /** 原生顶层面板的菜单必须挂在面板内，不能靠 z-index 越过 top layer。 */
  portalContainer?: ComponentProps<typeof SelectContent>['portalContainer']
  /** 默认向下展开，底部工具栏可指定向上。 */
  side?: 'top' | 'bottom'
  onChange(value: string): void
}) {
  const selected = options.find(option => option.value === value)
  const item = (option: SelectFieldOption) => <SelectItem className="canvas-select-item" key={option.value} value={option.value} disabled={option.disabled} title={option.label} style={option.fontFamily ? { fontFamily: option.fontFamily } : undefined}>{option.label}</SelectItem>
  const groups = new Map<string, SelectFieldOption[]>()
  if (options.some(option => option.group)) for (const option of options) { const key = option.group ?? ''; groups.set(key, [...(groups.get(key) ?? []), option]) }
  return <Select value={value} disabled={disabled} onValueChange={next => { if (next !== null) onChange(next) }}>
    <SelectTrigger aria-label={label} autoFocus={autoFocus} className="canvas-select-trigger" size="sm"><SelectValue>{selected?.label ?? placeholder ?? ''}</SelectValue></SelectTrigger>
    {/* 浮层按下与滚轮不该牵连调用处的容器（弹窗、时间轴各自有自己的处理） */}
    <SelectContent portalContainer={portalContainer} className={`canvas-select-menu${menuClassName ? ` ${menuClassName}` : ''}`} positionerClassName="canvas-select-positioner" align="start" alignItemWithTrigger={false} side={side} sideOffset={5} onPointerDown={event => event.stopPropagation()} onWheel={event => event.stopPropagation()}>
      {groups.size ? [...groups].map(([group, entries]) => <SelectGroup key={group}>{group && <SelectLabel>{group}</SelectLabel>}{entries.map(item)}</SelectGroup>) : options.map(item)}
    </SelectContent>
  </Select>
}
