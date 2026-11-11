/**
 * [INPUT]: 依赖全局快捷键目录、用户偏好、组合键录制与校验、终端平台标签和界面翻译。
 * [OUTPUT]: 提供 ShortcutsSection，点击按键修改应用绑定，只读说明当前对话搜索操作，按平台列出终端快捷键；三组共用逐键浅底标记、按键列宽和行间距。
 * [POS]: 设置页的快捷键分区，沿用设置页内容宽度；应用绑定可修改，对话搜索和终端清单只读，场景内操作留在所属界面。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
import { useEffect, useState } from 'react'
import { useTranslation } from 'react-i18next'
import { strokeCombo } from '@monkeyai/host-bridge'
import { HugeiconsIcon } from '@hugeicons/react'
import { RotateLeft01Icon } from '@hugeicons/core-free-icons'
import { Button } from '@monkeyai/ui/components/button'
import { Kbd, KbdGroup } from '@monkeyai/ui/components/kbd'
import { terminalShortcutLabel, type TerminalKeyAction } from '@/features/workspace/terminal-clipboard'
import { host } from '@/services/host'
import { Shortcut } from '@/shared/hotkeys/Shortcut'
import { checkBinding, DEFAULT_HOTKEYS, HOTKEYS, type BindingError, type HotkeyId } from '@/shared/hotkeys/registry'
import { isMac, useHotkeyBindings } from '@/shared/hotkeys/useHotkey'
import { usePrefs } from '@/shared/prefs/store'

const CONVERSATION_ACTIONS = [['open', 'mod+f'], ['next', 'enter'], ['previous', 'shift+enter'], ['close', 'escape']] as const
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
    <div className="flex w-full min-w-0 flex-col gap-8">
      <section className="flex flex-col gap-3">
        <div className="flex items-center justify-between gap-3">
          <h3 className="text-sm font-medium">{t('settings.shortcuts.global')}</h3>
          {customized && (
            <Button size="sm" variant="ghost" onClick={() => update({ shortcuts: {} })}>
              {t('settings.shortcuts.resetAll')}
            </Button>
          )}
        </div>
        <ul className="divide-y divide-border/60">
          {HOTKEYS.map(({ id }) => (
            <li key={id} className="flex min-h-11 items-center gap-3 py-1.5">
              <span className="min-w-0 flex-1 text-sm">{t(`settings.shortcuts.actions.${id}`)}</span>
              <Button
                size="sm"
                variant={recording === id ? 'secondary' : 'ghost'}
                className="min-w-28 shrink-0 px-2 font-normal"
                title={t(recording === id ? 'settings.shortcuts.cancel' : 'settings.shortcuts.edit')}
                aria-label={`${t(recording === id ? 'settings.shortcuts.cancel' : 'settings.shortcuts.edit')} ${t(`settings.shortcuts.actions.${id}`)}`}
                aria-pressed={recording === id}
                onClick={() => (recording === id ? stop() : start(id))}
              >
                {recording === id ? (
                  <span>{t('settings.shortcuts.recording')}</span>
                ) : bindings[id] ? (
                  <Shortcut combo={bindings[id]} />
                ) : (
                  <span className="text-muted-foreground">{t('settings.shortcuts.unset')}</span>
                )}
              </Button>
              {/* 未改过的行保留对齐空间；空绑定不能通过恢复默认抢回其他动作占用的按键。 */}
              <Button size="icon-sm" variant="ghost" className="size-7 shrink-0 text-muted-foreground disabled:invisible" title={t('settings.shortcuts.reset')} aria-label={`${t('settings.shortcuts.reset')} ${t(`settings.shortcuts.actions.${id}`)}`} disabled={bindings[id] === DEFAULT_HOTKEYS[id] || !(id in overrides)} onClick={() => reset(id)}>
                <HugeiconsIcon icon={RotateLeft01Icon} size={14} aria-hidden="true" />
              </Button>
            </li>
          ))}
        </ul>
        <p className={error ? 'text-sm text-destructive' : 'text-xs text-muted-foreground'} role={error ? 'alert' : undefined}>
          {error ? t(`settings.shortcuts.errors.${error}`, { modifier }) : t('settings.shortcuts.hint', { modifier })}
        </p>
      </section>
      <section className="flex flex-col gap-3 border-t pt-6">
        <h3 className="text-sm font-medium">{t('settings.shortcuts.conversation.title')}</h3>
        <ul className="divide-y divide-border/60">
          {CONVERSATION_ACTIONS.map(([action, combo]) => (
            <li key={action} className="flex min-h-11 items-center gap-3 py-1.5 pr-10">
              <span className="min-w-0 flex-1 text-sm">{t(`settings.shortcuts.conversation.${action}`)}</span>
              <Shortcut combo={combo} className="min-w-28 shrink-0 justify-center px-2" />
            </li>
          ))}
        </ul>
        <p className="text-xs text-muted-foreground">{t('settings.shortcuts.conversation.hint')}</p>
      </section>
      <section className="flex flex-col gap-3 border-t pt-6">
        <h3 className="text-sm font-medium">{t('settings.shortcuts.terminal.title')}</h3>
        <ul className="divide-y divide-border/60">
          {TERMINAL_ACTIONS.map(action => [action, terminalShortcutLabel(action, host.platform)] as const).filter(([, label]) => label).map(([action, label]) => (
            <li key={action} className="flex min-h-11 items-center gap-3 py-1.5 pr-10">
              <span className="min-w-0 flex-1 text-sm">{t(`settings.shortcuts.terminal.${action}`)}</span>
              <KbdGroup className="min-w-28 shrink-0 justify-center px-2">
                {label!.replace('⌘', '⌘+').split('+').map(key => <Kbd key={key}>{key}</Kbd>)}
              </KbdGroup>
            </li>
          ))}
        </ul>
      </section>
    </div>
  )
}
