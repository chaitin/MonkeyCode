/**
 * [INPUT]: 依赖宿主桥的 Linux 菜单入口状态、i18n 文案与按钮组件。
 * [OUTPUT]: 导出 LinuxDesktopEntrySection，仅在 AppImage + Wayland 且入口缺失时渲染创建按钮。
 * [POS]: 外观分区的 Linux 特例；宿主侧实现见 apps/desktop/src/main/desktop-entry.ts。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
import { useEffect, useState } from 'react'
import { useTranslation } from 'react-i18next'
import { toast } from 'sonner'
import type { LinuxDesktopEntryStatus } from '@monkeyai/host-bridge'
import { Button } from '@monkeyai/ui/components/button'
import { Spinner } from '@monkeyai/ui/components/spinner'
import { host } from '@/services/host'
import { errorMessage } from '@/shared/errors'

// Wayland 下合成器按窗口 app_id 找同名 .desktop 来取图标，AppImage 里那份不会进系统。
// 只在这条路上出现：其它平台、非 AppImage、已经装过入口时不占版面。
export function LinuxDesktopEntrySection() {
  const { t } = useTranslation()
  const [status, setStatus] = useState<LinuxDesktopEntryStatus | null>(null)
  const [creating, setCreating] = useState(false)

  useEffect(() => {
    let active = true
    void host
      .getLinuxDesktopEntry()
      .then((value) => {
        if (active) setStatus(value)
      })
      .catch(() => {})
    return () => {
      active = false
    }
  }, [])

  // 有入口但 Exec 还指着旧的 AppImage 时也要出现：从应用菜单点开会启动过期版本
  if (!status?.applicable || status.current) return null
  const updating = status.installed

  const apply = async () => {
    setCreating(true)
    try {
      setStatus(await host.createLinuxDesktopEntry())
      toast.success(t(`settings.appearance.linuxDesktopEntry.${updating ? 'updated' : 'created'}`))
    } catch (error) {
      toast.error(`${t('settings.appearance.linuxDesktopEntry.failed')}：${errorMessage(error)}`)
    } finally {
      setCreating(false)
    }
  }

  return (
    <section className="flex flex-col gap-3">
      <h3 className="text-sm font-medium">{t('settings.appearance.linuxDesktopEntry.title')}</h3>
      <div>
        <Button size="sm" variant="outline" disabled={creating} onClick={() => void apply()}>
          {creating && <Spinner />}
          {t(`settings.appearance.linuxDesktopEntry.${updating ? 'update' : 'action'}`)}
        </Button>
      </div>
      <p className="text-sm text-muted-foreground">{t(`settings.appearance.linuxDesktopEntry.${updating ? 'updateHint' : 'hint'}`)}</p>
    </section>
  )
}
