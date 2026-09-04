import { useTranslation } from 'react-i18next'
import { NavLink, Outlet } from 'react-router'
import { HugeiconsIcon } from '@hugeicons/react'
import { cn } from '@monkeyai/ui/lib/utils'
import { SETTINGS_SECTIONS } from '@/features/settings/sections'
import { PageHeader } from '@/shared/layout/PageHeader'

// 设置：主区内部再分左右，左边分区导航，右边分区内容（子路由）。
export function SettingsPage() {
  const { t } = useTranslation()
  return (
    <div className="flex h-full flex-col">
      <PageHeader title={t('settings.title')} />
      <div className="flex min-h-0 flex-1">
      <nav className="w-52 shrink-0 border-r p-2">
        <ul className="flex flex-col gap-0.5">
          {SETTINGS_SECTIONS.map((s) => (
            <li key={s.id}>
              <NavLink
                to={`/settings/${s.id}`}
                className={({ isActive }) =>
                  cn(
                    'flex items-center gap-2 rounded-md px-2.5 py-1.5 text-sm text-muted-foreground transition-colors hover:bg-accent hover:text-foreground',
                    isActive && 'bg-accent text-foreground',
                  )
                }
              >
                <HugeiconsIcon icon={s.icon} size={16} />
                {t(`settings.sections.${s.id}`)}
              </NavLink>
            </li>
          ))}
        </ul>
      </nav>
      <div className="min-w-0 flex-1 overflow-auto p-8">
        <Outlet />
      </div>
      </div>
    </div>
  )
}
