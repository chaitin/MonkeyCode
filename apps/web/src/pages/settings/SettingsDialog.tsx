/**
 * [INPUT]: 依赖应用设置事件、分区目录、路由 hook、宿主更新状态、共享更新红点和 SettingsSection。
 * [OUTPUT]: 导出 SettingsDialog，组合设置导航与当前分区，更新项复用 UpdateBadge 显示提醒。左侧导航带 settings-nav，使用中性浅底方圆矩形标记当前分区；普通控件由 settings.css 提供无硬边样式。打开期间在绘制前给根节点加上 data-settings-open，让设置页和门户出去的内层弹窗去掉控件浮雕，避免磨砂灰按钮先画出黏土边。
 * [POS]: 设备窗口在原会话上显示绑定设备的配置与名称。本机窗口接收应用设置与配对请求。
 *        连接失败时显示原因并允许原位重试。主题揭开期间按实际点击位置判断弹窗内外。关闭或后退时由弹窗通知宿主一次，返回原工作台。窄屏导航自动露出当前分区。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
import { useCallback, useEffect, useLayoutEffect, useRef } from 'react'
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
import { PHONE_PAIRING_DESTINATION, usePairingDialog } from '@/features/pairing/pairing-dialog'
import { useUpdateStatus } from '@/features/updates/useUpdateStatus'
import { UpdateBadge } from '@/features/updates/UpdateBadge'
import { DisconnectedBanner } from '@/features/sessions/DisconnectedBanner'
import { useSessions } from '@/features/sessions/store'
import { useSettings } from '@/features/settings/store'
import { SettingsSection } from './SettingsSection'
import './settings.css'

// 设置覆盖在当前工作台上；焦点、Esc 和嵌套编辑弹窗的关闭交给 Dialog 管理。
export function SettingsDialog() {
  const { t } = useTranslation()
  const { isOpen, section, sections, applicationSection, show, close } = useSettingsDialog()
  const { status: updateStatus } = useUpdateStatus()
  const target = windowTarget()
  const remote = target?.transport === 'relay'
  const connectionFailed = useSessions(s => !s.ready && Boolean(s.connectError))
  const hasConfig = useSettings(s => s.config !== null)
  const deviceOffline = remote && connectionFailed
  const wasOpen = useRef(false)
  const popup = useRef<HTMLDivElement>(null)
  const forwardedSection = useRef<typeof applicationSection>(undefined)
  const revealNav = useCallback((nav: HTMLElement | null) => {
    if (!nav) return
    const reveal = () => {
      const active = nav.querySelector<HTMLElement>(`[data-section="${section}"]`)
      if (!active || nav.scrollWidth <= nav.clientWidth) return
      nav.scrollLeft = active.offsetLeft - (nav.clientWidth - active.offsetWidth) / 2
    }
    const observer = new ResizeObserver(reveal)
    observer.observe(nav)
    reveal()
    return () => observer.disconnect()
  }, [section])
  useEffect(() => host.applicationSettings?.onOpen(value => {
    if (remote) return
    if (value === PHONE_PAIRING_DESTINATION) usePairingDialog.getState().receive()
    else show(SETTINGS_SECTIONS.find(item => item.id === value)?.id ?? 'account')
  }), [show, remote])
  useEffect(() => {
    if (applicationSection && forwardedSection.current !== applicationSection) {
      close()
      show(applicationSection)
    }
    forwardedSection.current = applicationSection
  }, [applicationSection, close, show])
  useEffect(() => {
    if (!remote && wasOpen.current && !isOpen) void host.applicationSettings?.closed().catch(() => {})
    wasOpen.current = isOpen
  }, [isOpen, remote])
  useLayoutEffect(() => {
    if (!isOpen || applicationSection) return
    document.documentElement.setAttribute('data-settings-open', '')
    return () => { document.documentElement.removeAttribute('data-settings-open') }
  }, [isOpen, applicationSection])
  if (applicationSection) return null

  return (
    <Dialog open={isOpen} onOpenChange={(open, details) => {
      if (open) return
      // 全页快照会把弹窗上的第二次点击报告给 html，而不是原来的主题按钮。
      if (details.reason === 'outside-press' && document.documentElement.dataset.themeVt && details.event instanceof MouseEvent) {
        const bounds = popup.current?.getBoundingClientRect()
        const { clientX, clientY } = details.event
        if (bounds && clientX >= bounds.left && clientX < bounds.right && clientY >= bounds.top && clientY < bounds.bottom) {
          details.cancel()
          return
        }
      }
      close()
    }}>
      <DialogContent
        ref={popup}
        showCloseButton={false}
        className="settings-dialog flex h-[min(48rem,calc(100svh-var(--titlebar-height)-2rem))] w-[calc(100%-2rem)] max-w-none flex-col gap-0 overflow-hidden bg-background p-0 text-foreground sm:max-w-6xl"
      >
        <div className="flex h-12 shrink-0 items-center gap-2 px-5">
          <DialogTitle className="min-w-0 truncate">{t('settings.title')}{remote && ` · ${target.name || target.machineId}`}</DialogTitle>
          <div className="ml-auto flex items-center gap-2">
            <DialogClose render={<Button variant="ghost" size="icon-sm" aria-label={t('settings.close')} title={t('settings.close')} />}>
              <HugeiconsIcon icon={Cancel01Icon} size={16} />
            </DialogClose>
          </div>
        </div>
        <div className="flex min-h-0 flex-1 flex-col sm:flex-row">
          <nav ref={revealNav} aria-label={t('settings.title')} className="settings-nav relative flex shrink-0 gap-4 overflow-auto overscroll-contain border-b p-2 sm:w-52 sm:flex-col sm:border-r sm:border-b-0 sm:p-3">
            {SETTINGS_SECTION_GROUPS.filter(group => sections.some(item => item.group === group)).map(group => <div key={group} className={cn('shrink-0', group === 'support' && 'sm:mt-auto sm:pt-3')}>
              {group === 'support' ? <Separator className="mb-3 hidden sm:block" /> : <p className="mb-2 hidden px-2 text-xs font-medium text-muted-foreground sm:block">{t('settings.groups.' + group)}</p>}
              <ul className="flex w-max gap-1 sm:w-full sm:flex-col">
                {sections.filter(item => item.group === group).map((s) => (
                  <li key={s.id} className="w-32 shrink-0 sm:w-full">
                    <Button
                      type="button"
                      variant="ghost"
                      size="sm"
                      aria-current={section === s.id ? 'page' : undefined}
                      data-section={s.id}
                      onClick={() => show(s.id)}
                      className="relative w-full justify-start gap-3 whitespace-nowrap"
                    >
                      <HugeiconsIcon icon={s.icon} size={16} />
                      <span className="truncate">{t(`settings.sections.${s.id}`)}</span>
                      {s.id === 'updates' && <UpdateBadge status={updateStatus} className="ml-auto" />}
                    </Button>
                  </li>
                ))}
              </ul>
            </div>)}
          </nav>
          <div key={section} data-settings-scroll className="min-h-0 min-w-0 flex-1 overflow-auto overscroll-contain [scrollbar-gutter:stable]">
            <div className="w-full min-w-0 p-5 sm:p-8">
              {deviceOffline && <DisconnectedBanner />}
              {(!deviceOffline || hasConfig || section === 'knowledgeBases') && <SettingsSection section={section} remote={remote} />}
            </div>
          </div>
        </div>
      </DialogContent>
    </Dialog>
  )
}
