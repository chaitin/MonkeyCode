/**
 * [INPUT]: 依赖应用设置事件、分区目录、路由 hook、宿主更新状态、共享更新红点和 SettingsSection。
 * [OUTPUT]: 导出 SettingsDialog，组合设置导航与当前分区，更新项复用 UpdateBadge 显示提醒。左侧导航带 settings-nav，供浮雕主题铺未选中项悬浮。打开期间在绘制前给根节点加上 data-settings-open，让设置页和门户出去的内层弹窗去掉控件浮雕，避免磨砂灰按钮先画出黏土边。
 * [POS]: 应用页面的设置入口；边缘样式沿用公共弹窗主题，资源作用范围由各分区说明。
 *        接收远程工作台跳转，关闭或后退返回原工作台。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
import { useEffect, useLayoutEffect, useRef } from 'react'
import { useTranslation } from 'react-i18next'
import { HugeiconsIcon } from '@hugeicons/react'
import { Cancel01Icon } from '@hugeicons/core-free-icons'
import { Button } from '@monkeyai/ui/components/button'
import { Dialog, DialogClose, DialogContent, DialogTitle } from '@monkeyai/ui/components/dialog'
import { Separator } from '@monkeyai/ui/components/separator'
import { cn } from '@monkeyai/ui/lib/utils'
import { SETTINGS_SECTION_GROUPS, SETTINGS_SECTIONS } from '@/features/settings/sections'
import { host, windowTarget } from '@/services/host'
import { useSettingsDialog } from '@/features/settings/useSettingsDialog'
import { useUpdateStatus } from '@/features/updates/useUpdateStatus'
import { UpdateBadge } from '@/features/updates/UpdateBadge'
import { SettingsSection } from './SettingsSection'

// 设置覆盖在当前工作台上；焦点、Esc 和嵌套编辑弹窗的关闭交给 Dialog 管理。
export function SettingsDialog() {
  const { t } = useTranslation()
  const { isOpen, section, sections, show, close } = useSettingsDialog()
  const { status: updateStatus } = useUpdateStatus()
  const remote = windowTarget()?.transport === 'relay'
  const wasOpen = useRef(false)
  useEffect(() => host.applicationSettings?.onOpen(value => {
    if (!remote) show(SETTINGS_SECTIONS.find(item => item.id === value)?.id ?? 'account')
  }), [show, remote])
  useEffect(() => {
    if (remote && isOpen && host.applicationSettings) { close(); show(section) }
  }, [remote, isOpen, section, close, show])
  useEffect(() => {
    if (!remote && wasOpen.current && !isOpen) void host.applicationSettings?.closed().catch(() => {})
    wasOpen.current = isOpen
  }, [isOpen, remote])
  useLayoutEffect(() => {
    if (!isOpen || (remote && host.applicationSettings)) return
    document.documentElement.setAttribute('data-settings-open', '')
    return () => { document.documentElement.removeAttribute('data-settings-open') }
  }, [isOpen, remote])
  if (remote && host.applicationSettings) return null

  return (
    <Dialog open={isOpen} onOpenChange={(open) => !open && close()}>
      <DialogContent
        showCloseButton={false}
        className="flex h-[min(48rem,calc(100svh-var(--titlebar-height)-2rem))] w-[calc(100%-2rem)] max-w-none flex-col gap-0 overflow-hidden bg-background p-0 text-foreground sm:max-w-6xl"
      >
        <div className="flex h-12 shrink-0 items-center gap-2 border-b px-5">
          <DialogTitle>{t('settings.title')}</DialogTitle>
          <div className="ml-auto flex items-center gap-2">
            <DialogClose render={<Button variant="ghost" size="icon-sm" aria-label={t('settings.close')} title={t('settings.close')} />}>
              <HugeiconsIcon icon={Cancel01Icon} size={16} />
            </DialogClose>
          </div>
        </div>
        <div className="flex min-h-0 flex-1 flex-col sm:flex-row">
          <nav aria-label={t('settings.title')} className="settings-nav flex shrink-0 gap-4 overflow-auto overscroll-contain border-b bg-muted/30 p-2 sm:w-44 sm:flex-col sm:border-r sm:border-b-0 sm:p-3">
            {SETTINGS_SECTION_GROUPS.map(group => <div key={group} className={cn('shrink-0', group === 'support' && 'sm:mt-auto sm:pt-3')}>
              {group === 'support' ? <Separator className="mb-3 hidden sm:block" /> : <p className="mb-2 hidden px-2 text-xs font-medium text-muted-foreground sm:block">{t('settings.groups.' + group)}</p>}
              <ul className="flex w-max gap-1 sm:w-full sm:flex-col">
                {sections.filter(item => item.group === group).map((s) => (
                  <li key={s.id} className="w-32 shrink-0 sm:w-full">
                    <Button
                      type="button"
                      variant="ghost"
                      size="sm"
                      aria-current={section === s.id ? 'page' : undefined}
                      onClick={() => show(s.id)}
                      className={cn(
                        'relative w-full justify-start gap-3 whitespace-nowrap text-muted-foreground',
                        // 选中项：主题色浅底加主题色图标，文字保持正常前景色；主题色文字压在同色浅底上，浅色模式下对比度不够
                        section === s.id && 'bg-primary-text/10 text-foreground hover:bg-primary-text/10 dark:hover:bg-primary-text/10',
                      )}
                    >
                      <HugeiconsIcon icon={s.icon} size={16} className={section === s.id ? 'text-primary-text' : undefined} />
                      <span className="truncate">{t(`settings.sections.${s.id}`)}</span>
                      {s.id === 'updates' && <UpdateBadge status={updateStatus} className="ml-auto" />}
                    </Button>
                  </li>
                ))}
              </ul>
            </div>)}
          </nav>
          <div key={section} data-settings-scroll className="min-h-0 min-w-0 flex-1 overflow-auto overscroll-contain [scrollbar-gutter:stable]">
            <div className="w-full min-w-0 p-5 sm:p-6">
              <SettingsSection section={section} />
            </div>
          </div>
        </div>
      </DialogContent>
    </Dialog>
  )
}
