import { useTranslation } from 'react-i18next'
import { HugeiconsIcon } from '@hugeicons/react'
import { Comment01Icon } from '@hugeicons/core-free-icons'
import { SidebarMenuButton, SidebarMenuItem } from '@monkeyai/ui/components/sidebar'
import { useFeedbackDialog } from './dialog-store'

/** 侧栏底部的常驻入口，和积分、设置并排。服务端是否支持要到提交时才知道，所以入口一直显示。 */
export function FeedbackEntry() {
  const { t } = useTranslation()
  const open = useFeedbackDialog(s => s.open)
  const show = useFeedbackDialog(s => s.show)
  return (
    <SidebarMenuItem>
      <SidebarMenuButton isActive={open} aria-haspopup="dialog" aria-expanded={open} title={t('feedback.entry')} onClick={() => show()}>
        <HugeiconsIcon icon={Comment01Icon} size={16} />
        <span>{t('feedback.entry')}</span>
      </SidebarMenuButton>
    </SidebarMenuItem>
  )
}
