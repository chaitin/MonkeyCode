import { Kbd, KbdGroup } from '@monkeyai/ui/components/kbd'
import { shortcutKeys } from './useHotkey'

/** 显示一个快捷键：每个键一个 Kbd，组合用 KbdGroup（官方用法） */
export function Shortcut({ combo, className }: { combo: string; className?: string }) {
  return (
    <KbdGroup className={className}>
      {shortcutKeys(combo).map((k) => (
        <Kbd key={k}>{k}</Kbd>
      ))}
    </KbdGroup>
  )
}
