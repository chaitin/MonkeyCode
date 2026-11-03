/**
 * [INPUT]: 依赖共享 Input、原生输入属性与局部搜索框样式。
 * [OUTPUT]: 提供 PickerSearchInput，统一选择菜单的搜索外观；containerClassName 供调用方设置外壳位置。
 * [POS]: 模型、能力与设计资源选择器共用的输入外壳；检索、键盘导航和弹层状态由调用方控制。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
import type { ComponentProps } from 'react'
import { Input } from '@monkeyai/ui/components/input'
import { cn } from '@monkeyai/ui/lib/utils'
import './picker-search-input.css'

export function PickerSearchInput({ className, containerClassName, ...props }: ComponentProps<typeof Input> & { containerClassName?: string }) {
  return <div className={cn('capability-search', containerClassName)}>
    <Input {...props} className={cn('h-full min-h-0 min-w-0 border-0 bg-transparent px-0 py-0 text-xs shadow-none focus-visible:border-transparent focus-visible:ring-0', className)} />
  </div>
}
