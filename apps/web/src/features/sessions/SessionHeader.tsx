import { useTranslation } from 'react-i18next'
import { Tooltip, TooltipContent, TooltipTrigger } from '@monkeyai/ui/components/tooltip'
import { PageHeader } from '@/shared/layout/PageHeader'
import type { SessionView } from './store'
import { HugeiconsIcon } from '@hugeicons/react'
import { SidebarRightIcon } from '@hugeicons/core-free-icons'
import { Button } from '@monkeyai/ui/components/button'
import { sessionDisplayStatus } from './session-status'
import { SessionStatusBadge } from './SessionStatus'
import { SubagentMenu } from './SubagentMenu'

interface SessionHeaderProps {
  session: Pick<SessionView, 'id' | 'title' | 'cwd' | 'isDefaultWorkspace' | 'status' | 'ask' | 'question' | 'files' | 'tasks'>
  projectName?: string
  /** 右栏工作区的状态与入口；由页面接线，头部不直接依赖工作区 feature */
  workspace?: { visible: boolean; show(): void }
  designChat?: { visible: boolean; toggle(): void }
}

export function SessionHeader({ session, projectName, workspace, designChat }: SessionHeaderProps) {
  const { t } = useTranslation()
  const folderName = session.isDefaultWorkspace ? '' : session.cwd.split(/[\\/]/).filter(Boolean).pop() || session.cwd
  const title = session.title || folderName || t('nav.newSession')
  const project = projectName || folderName
  const status = sessionDisplayStatus(session.status, !!session.ask, !!session.question)

  const workspaceName = (
    <Tooltip>
      <TooltipTrigger render={<span tabIndex={0} className="block truncate rounded-sm outline-none focus-visible:ring-2 focus-visible:ring-ring/50" />}>{project}</TooltipTrigger>
      <TooltipContent side="bottom" align="start" className="max-w-[min(24rem,calc(100vw-2rem))]">
        <span className="break-all">{session.cwd}</span>
      </TooltipContent>
    </Tooltip>
  )

  return (
    <PageHeader title={project === title ? workspaceName : title} breadcrumb={project && project !== title ? workspaceName : undefined}
      right={<>
        <SubagentMenu sessionId={session.id} tasks={session.tasks} />
        {designChat && <Button variant="ghost" size="sm" className="gap-1.5 text-xs text-muted-foreground" onClick={designChat.toggle} aria-expanded={designChat.visible} aria-controls="design-session-chat" title={designChat.visible ? '收起聊天' : '展开聊天'}>
          <HugeiconsIcon icon={SidebarRightIcon} size={14} />{designChat.visible ? '收起聊天' : '展开聊天'}
        </Button>}
        {workspace && !workspace.visible && <Button variant="ghost" size="sm" className="gap-1.5 text-xs text-muted-foreground" onClick={() => workspace.show()} aria-label={t('workspace.open')} title={t('workspace.open')}>
          <HugeiconsIcon icon={SidebarRightIcon} size={14} />{t('workspace.title')}
        </Button>}
      </>}>
      <SessionStatusBadge status={status} />
    </PageHeader>
  )
}
