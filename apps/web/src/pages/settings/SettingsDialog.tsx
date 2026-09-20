import { useTranslation } from 'react-i18next'
import { HugeiconsIcon } from '@hugeicons/react'
import { Cancel01Icon } from '@hugeicons/core-free-icons'
import { Button } from '@monkeyai/ui/components/button'
import { Dialog, DialogClose, DialogContent, DialogTitle } from '@monkeyai/ui/components/dialog'
import { cn } from '@monkeyai/ui/lib/utils'
import { SETTINGS_SECTIONS } from '@/features/settings/sections'
import { useSettingsDialog } from '@/features/settings/useSettingsDialog'
import { Shortcut } from '@/shared/hotkeys/Shortcut'
import { SettingsSection } from './SettingsSection'

// 设置覆盖在当前工作台上；焦点、Esc 和嵌套编辑弹窗的关闭交给 Dialog 管理。
export function SettingsDialog() {
  const { t } = useTranslation()
  const { isOpen, section, show, close } = useSettingsDialog()

  return (
    <Dialog open={isOpen} onOpenChange={(open) => !open && close()}>
      <DialogContent
        showCloseButton={false}
        className="flex h-[min(48rem,calc(100svh-var(--titlebar-height)-2rem))] w-[calc(100%-2rem)] max-w-none flex-col gap-0 overflow-hidden bg-background p-0 text-foreground shadow-2xl sm:max-w-6xl"
      >
        <div className="flex h-14 shrink-0 items-center gap-2 border-b px-5">
          <DialogTitle>{t('settings.title')}</DialogTitle>
          <div className="ml-auto flex items-center gap-2">
            <Shortcut combo="escape" className="text-muted-foreground" />
            <DialogClose render={<Button variant="ghost" size="icon-sm" aria-label={t('settings.close')} title={t('settings.close')} />}>
              <HugeiconsIcon icon={Cancel01Icon} size={16} />
            </DialogClose>
          </div>
        </div>
        <div className="flex min-h-0 flex-1 flex-col sm:flex-row">
          <nav aria-label={t('settings.title')} className="shrink-0 overflow-auto overscroll-contain border-b bg-muted/30 p-2 sm:w-48 sm:border-r sm:border-b-0 sm:p-3">
            <ul className="flex w-max gap-0.5 sm:w-full sm:flex-col">
              {SETTINGS_SECTIONS.map((s) => (
                <li key={s.id} className="w-32 shrink-0 sm:w-full">
                  <Button
                    type="button"
                    variant="ghost"
                    size="sm"
                    aria-current={section === s.id ? 'page' : undefined}
                    onClick={() => show(s.id)}
                    className={cn(
                      'w-full justify-start whitespace-nowrap text-muted-foreground',
                      section === s.id && 'bg-accent text-accent-foreground',
                    )}
                  >
                    <HugeiconsIcon icon={s.icon} size={16} />
                    <span className="truncate">{t(`settings.sections.${s.id}`)}</span>
                  </Button>
                </li>
              ))}
            </ul>
          </nav>
          <div key={section} className="min-h-0 min-w-0 flex-1 overflow-auto overscroll-contain [scrollbar-gutter:stable]">
            <div className="mx-auto w-full max-w-4xl p-5 sm:p-6 lg:p-8">
              <SettingsSection section={section} />
            </div>
          </div>
        </div>
      </DialogContent>
    </Dialog>
  )
}
