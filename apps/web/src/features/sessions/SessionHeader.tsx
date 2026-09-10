import { useTranslation } from 'react-i18next'
import { Tooltip, TooltipContent, TooltipTrigger } from '@monkeyai/ui/components/tooltip'
import { cn } from '@monkeyai/ui/lib/utils'
import { PageHeader } from '@/shared/layout/PageHeader'
import type { SessionView } from './store'
import { HugeiconsIcon } from '@hugeicons/react'
import { SidebarRightIcon } from '@hugeicons/core-free-icons'
import { Button } from '@monkeyai/ui/components/button'
import { useContextPanel } from '@/shared/layout/useContextPanel'

interface SessionHeaderProps {
  session: Pick<SessionView, 'title' | 'cwd' | 'isDefaultWorkspace' | 'status' | 'ask' | 'question' | 'files'>
  projectName?: string
}

export function SessionHeader({ session, projectName }: SessionHeaderProps) {
  const { t } = useTranslation()
  const panel = useContextPanel()
  const folderName = session.isDefaultWorkspace ? '' : session.cwd.split(/[\\/]/).filter(Boolean).pop() || session.cwd
  const title = session.title || folderName || t('nav.newSession')
  const project = projectName || folderName
  const status = session.status === 'error' ? 'error' : session.ask ? 'awaitingApproval' : session.question ? 'awaitingInput' : session.status === 'running' ? 'running' : null

  const workspace = (
    <Tooltip>
      <TooltipTrigger render={<span tabIndex={0} className="block truncate rounded-sm outline-none focus-visible:ring-2 focus-visible:ring-ring/50" />}>{project}</TooltipTrigger>
      <TooltipContent side="bottom" align="start" className="max-w-[min(24rem,calc(100vw-2rem))]">
        <span className="break-all">{session.cwd}</span>
      </TooltipContent>
    </Tooltip>
  )

  return (
    <PageHeader title={project === title ? workspace : title} breadcrumb={project && project !== title ? workspace : undefined}
      right={!panel.visible && <Button variant="ghost" size="sm" className="gap-1.5 text-xs text-muted-foreground" onClick={() => panel.show()} aria-label={t('workspace.open')} title={t('workspace.open')}>
        <HugeiconsIcon icon={SidebarRightIcon} size={14} />{t('workspace.title')}
      </Button>}>
      {status && (
        <span role="status" className={cn('inline-flex shrink-0 items-center gap-1.5 text-xs text-muted-foreground', status === 'error' && 'text-destructive')}>
          <span
            aria-hidden="true"
            className={cn(
              'size-1.5 shrink-0 rounded-full',
              status === 'running' ? 'bg-emerald-500 motion-safe:animate-pulse' : status === 'error' ? 'bg-destructive' : 'bg-amber-500',
            )}
          />
          {t(`status.${status}`)}
        </span>
      )}
    </PageHeader>
  )
}
