/**
 * [INPUT]: 读取已应用的界面语言和可选语言，使用共享菜单。
 * [OUTPUT]: 提供登录前后可用的语言菜单。每个选项标明自身语言，供读屏器切换发音。
 * [POS]: 通过共用入口应用并保存用户选择，各窗口订阅设备偏好更新界面。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
import { useTranslation } from 'react-i18next'
import { HugeiconsIcon } from '@hugeicons/react'
import { Globe02Icon } from '@hugeicons/core-free-icons'
import { Button } from '@monkeyai/ui/components/button'
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuRadioGroup,
  DropdownMenuRadioItem,
  DropdownMenuTrigger,
} from '@monkeyai/ui/components/dropdown-menu'
import { isDesktopLocale } from '@monkeyai/host-bridge'
import { LOCALES, selectLocale } from '@/shared/i18n'

export function LanguageSwitch({ className }: { className?: string }) {
  const { t, i18n } = useTranslation()
  const locale = i18n.language
  const current = LOCALES.find((l) => l.value === locale)?.label ?? locale

  return (
    <DropdownMenu>
      <DropdownMenuTrigger render={<Button variant="ghost" size="sm" className={className} aria-label={t('nav.language')} />}>
        <HugeiconsIcon icon={Globe02Icon} size={16} />
        <span lang={locale} dir="auto">{current}</span>
      </DropdownMenuTrigger>
      <DropdownMenuContent align="end">
        <DropdownMenuRadioGroup
          value={locale}
          onValueChange={(value) => {
            if (isDesktopLocale(value)) void selectLocale(value)
          }}
        >
          {LOCALES.map((l) => (
            <DropdownMenuRadioItem key={l.value} value={l.value}>
              <span lang={l.value} dir="auto">{l.label}</span>
            </DropdownMenuRadioItem>
          ))}
        </DropdownMenuRadioGroup>
      </DropdownMenuContent>
    </DropdownMenu>
  )
}
