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
