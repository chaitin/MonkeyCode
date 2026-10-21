import { useEffect, useState } from 'react'
import { useTranslation } from 'react-i18next'
import { strokeCombo } from '@monkeyai/host-bridge'
import { Button } from '@monkeyai/ui/components/button'
import { Kbd } from '@monkeyai/ui/components/kbd'
import { terminalShortcutLabel, type TerminalKeyAction } from '@/features/workspace/terminal-clipboard'
import { host } from '@/services/host'
import { Shortcut } from '@/shared/hotkeys/Shortcut'
import { checkBinding, DEFAULT_HOTKEYS, HOTKEYS, type BindingError, type HotkeyId } from '@/shared/hotkeys/registry'
import { isMac, useHotkeyBindings } from '@/shared/hotkeys/useHotkey'
import { usePrefs } from '@/shared/prefs/store'

const TERMINAL_ACTIONS: TerminalKeyAction[] = ['copy', 'paste', 'selectAll', 'clear']

export function ShortcutsSection() {
  const { t } = useTranslation()
  const overrides = usePrefs((s) => s.shortcuts)
  const update = usePrefs((s) => s.update)
  const bindings = useHotkeyBindings()
  const [recording, setRecording] = useState<HotkeyId | null>(null)
  const [error, setError] = useState<BindingError | null>(null)
  const customized = HOTKEYS.some((h) => bindings[h.id] !== DEFAULT_HOTKEYS[h.id])
  const modifier = isMac ? '⌘' : 'Ctrl'

  const stop = () => {
    setRecording(null)
    setError(null)
  }
  const start = (id: HotkeyId) => {
    setRecording(id)
    setError(null)
  }

  // 录制期间整页的按键都归这里：capture 阶段先截下来，全局快捷键和输入框都别跟着响应
  useEffect(() => {
    if (!recording) return
    const onKeyDown = (event: KeyboardEvent) => {
      event.preventDefault()
      event.stopPropagation()
      if (event.key === 'Escape') return stop()
      const combo = strokeCombo(event, isMac)
      // 只按下修饰键时继续等真正的那个键
      if (!combo) return
      const problem = checkBinding(recording, combo, bindings)
      if (problem) return setError(problem)
      update({ shortcuts: { ...overrides, [recording]: combo } })
      stop()
    }
    window.addEventListener('keydown', onKeyDown, true)
    return () => window.removeEventListener('keydown', onKeyDown, true)
  }, [recording, bindings, overrides, update])

  const reset = (id: HotkeyId) => {
    const { [id]: _removed, ...rest } = overrides
    update({ shortcuts: rest })
  }

  return (
    <div className="flex min-w-0 flex-col gap-8">
      <section className="flex flex-col gap-3">
        <div className="flex items-center justify-between gap-3">
          <h3 className="text-sm font-medium">{t('settings.shortcuts.global')}</h3>
          {customized && (
            <Button size="sm" variant="ghost" onClick={() => update({ shortcuts: {} })}>
              {t('settings.shortcuts.resetAll')}
            </Button>
          )}
        </div>
        <ul className="divide-y rounded-xl border">
          {HOTKEYS.map(({ id }) => (
            <li key={id} className="flex items-center gap-3 px-4 py-3">
              <span className="min-w-0 flex-1 truncate text-sm">{t(`settings.shortcuts.actions.${id}`)}</span>
              {recording === id ? (
                <span className="text-sm text-muted-foreground">{t('settings.shortcuts.recording')}</span>
              ) : bindings[id] ? (
                <Shortcut combo={bindings[id]} />
              ) : (
                <span className="text-sm text-muted-foreground">{t('settings.shortcuts.unset')}</span>
              )}
              <Button size="sm" variant={recording === id ? 'default' : 'outline'} onClick={() => (recording === id ? stop() : start(id))}>
                {t(recording === id ? 'settings.shortcuts.cancel' : 'settings.shortcuts.edit')}
              </Button>
              {/* 空着是因为默认键被用户给别的动作占了，这一行自己没改过，恢复默认也拿不回那个键 */}
              <Button size="sm" variant="ghost" disabled={bindings[id] === DEFAULT_HOTKEYS[id] || !(id in overrides)} onClick={() => reset(id)}>
                {t('settings.shortcuts.reset')}
              </Button>
            </li>
          ))}
        </ul>
        <p className="text-sm text-muted-foreground">
          {error ? t(`settings.shortcuts.errors.${error}`, { modifier }) : t('settings.shortcuts.hint', { modifier })}
        </p>
      </section>
      <section className="flex flex-col gap-3">
        <h3 className="text-sm font-medium">{t('settings.shortcuts.fixed')}</h3>
        <ul className="divide-y rounded-xl border">
          <li className="flex items-center gap-3 px-4 py-3">
            <span className="min-w-0 flex-1 truncate text-sm">{t('settings.shortcuts.closeDialog')}</span>
            <Shortcut combo="escape" />
          </li>
          {/* 没有快捷键的动作（macOS 以外的清屏）不列 */}
          {TERMINAL_ACTIONS.map((action) => [action, terminalShortcutLabel(action, host.platform)] as const).filter(([, label]) => label).map(([action, label]) => (
            <li key={action} className="flex items-center gap-3 px-4 py-3">
              <span className="min-w-0 flex-1 truncate text-sm">{t(`settings.shortcuts.terminal.${action}`)}</span>
              <Kbd>{label}</Kbd>
            </li>
          ))}
        </ul>
        <p className="text-sm text-muted-foreground">{t('settings.shortcuts.fixedHint')}</p>
      </section>
    </div>
  )
}
