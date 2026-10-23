/**
 * [INPUT]: 依赖共享 Kbd 组件、平台按键显示转换及全局动作的当前绑定。
 * [OUTPUT]: 提供固定组合键 Shortcut 与跟随用户绑定的 HotkeyHint。
 * [POS]: 快捷键的展示层；空绑定不渲染，不注册或消费键盘事件。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
import { Kbd, KbdGroup } from '@monkeyai/ui/components/kbd'
import { shortcutKeys, useHotkeyBinding } from './useHotkey'
import type { HotkeyId } from './registry'

/** 显示一个快捷键：每个键一个 Kbd，组合用 KbdGroup（官方用法）；空着的动作什么也不显示 */
export function Shortcut({ combo, className }: { combo: string; className?: string }) {
  if (!combo) return null
  return (
    <KbdGroup className={className}>
      {shortcutKeys(combo).map((k) => (
        <Kbd key={k}>{k}</Kbd>
      ))}
    </KbdGroup>
  )
}

/** 显示某个动作当前绑定的键；用户改过之后这里跟着变 */
export function HotkeyHint({ id, className }: { id: HotkeyId; className?: string }) {
  return <Shortcut combo={useHotkeyBinding(id)} className={className} />
}
