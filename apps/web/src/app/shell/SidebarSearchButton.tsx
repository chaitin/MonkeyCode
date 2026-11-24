import { useTranslation } from 'react-i18next'
import { HugeiconsIcon } from '@hugeicons/react'
import { Search01Icon } from '@hugeicons/core-free-icons'
import { Button } from '@monkeyai/ui/components/button'
import { IconButtonTip } from '@/shared/ui/IconButtonTip'
import { isMac, shortcutKeys, useHotkeyBinding } from '@/shared/hotkeys/useHotkey'
import { useSearchDialog } from './search-dialog'

export function SidebarSearchButton({ compact = false }: { compact?: boolean }) {
  const { t } = useTranslation()
  const search = useSearchDialog(s => s.setOpen)
  const keys = shortcutKeys(useHotkeyBinding('searchSessions')).join(isMac ? '' : '+')
  const label = t('nav.search')
  return <IconButtonTip label={[label, keys].filter(Boolean).join(' · ')} side={compact ? 'right' : 'bottom'}>
    <Button type="button" variant="ghost" size="icon-sm" className="sidebar-search-toggle" aria-haspopup="dialog" aria-label={label} onClick={() => search(true)}>
      <HugeiconsIcon icon={Search01Icon} size={16} strokeWidth={1.65} />
    </Button>
  </IconButtonTip>
}
