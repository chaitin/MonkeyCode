/**
 * [INPUT]: 依赖会话摘要、任务状态、页面标题与调用方提供的工作区回调。
 * [OUTPUT]: 提供 SessionHeader，展示标题、状态、子任务及可用面板入口。
 * [POS]: 会话头部展示层；面板可用性由页面决定，不自行选择执行设备。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
import { useTranslation } from 'react-i18next'
import { Tooltip, TooltipContent, TooltipTrigger } from '@monkeyai/ui/components/tooltip'
import { PageHeader } from '@/shared/layout/PageHeader'
import type { SessionView } from './store'
import { HugeiconsIcon } from '@hugeicons/react'
import { Globe02Icon, SidebarRightIcon } from '@hugeicons/core-free-icons'
import { Button } from '@monkeyai/ui/components/button'
import { sessionDisplayStatus } from './session-status'
import { SessionStatusBadge } from './SessionStatus'
import { SubagentMenu } from './SubagentMenu'

interface SessionHeaderProps {
  session: Pick<SessionView, 'id' | 'title' | 'cwd' | 'isDefaultWorkspace' | 'status' | 'ask' | 'question' | 'files' | 'tasks'>
  projectName?: string
  awaitingInput?: boolean
  /** 右栏浏览器、工作区的状态与入口；由页面接线，头部不直接依赖工作区 feature */
  browser?: { visible: boolean; toggle(): void }
  workspace?: { visible: boolean; toggle(): void }
  designChat?: { visible: boolean; toggle(): void }
  /** 设计对话栏不放收起聊天列表的入口，避免和收起对话框混在一起 */
  sidebarTrigger?: boolean
}

export function SessionHeader({ session, projectName, awaitingInput = false, browser, workspace, designChat, sidebarTrigger = true }: SessionHeaderProps) {
  const { t } = useTranslation()
  const folderName = session.isDefaultWorkspace ? '' : session.cwd.split(/[\\/]/).filter(Boolean).pop() || session.cwd
  const title = session.title || folderName || t('nav.newSession')
  const project = projectName || folderName
  const status = sessionDisplayStatus(session.status, !!session.ask, !!session.question || awaitingInput)

  const workspaceName = (
    <Tooltip>
      <TooltipTrigger render={<span tabIndex={0} className="block truncate rounded-sm outline-none focus-visible:ring-2 focus-visible:ring-ring/50" />}>{project}</TooltipTrigger>
      <TooltipContent side="bottom" align="start" className="max-w-[min(24rem,calc(100vw-2rem))]">
        <span className="break-all">{session.cwd}</span>
      </TooltipContent>
    </Tooltip>
  )

  return (
    <PageHeader className="session-page-header" title={project === title ? workspaceName : title} breadcrumb={project && project !== title ? workspaceName : undefined} sidebarTrigger={sidebarTrigger}
      right={<>
        <SubagentMenu sessionId={session.id} tasks={session.tasks} />
        {!designChat && browser && <Button variant="ghost" size="sm" className="session-header-action gap-1.5 text-sm text-muted-foreground" onClick={browser.toggle} aria-expanded={browser.visible} aria-label={t(browser.visible ? 'workspace.browser.close' : 'workspace.browser.open')} title={t(browser.visible ? 'workspace.browser.close' : 'workspace.browser.open')}>
          <HugeiconsIcon icon={Globe02Icon} size={16} aria-hidden="true" /><span className="session-header-action-label">{t('workspace.tabs.browser')}</span>
        </Button>}
        {designChat ? designChat.visible && <Button variant="ghost" size="icon-sm" className="text-muted-foreground" onClick={() => designChat.toggle()} aria-label="收起对话" title="收起对话">
          <HugeiconsIcon icon={SidebarRightIcon} size={16} aria-hidden="true" />
        </Button> : workspace && <Button variant="ghost" size="sm" className="session-header-action gap-1.5 text-sm text-muted-foreground" onClick={workspace.toggle} aria-expanded={workspace.visible} aria-label={t(workspace.visible ? 'workspace.close' : 'workspace.open')} title={t(workspace.visible ? 'workspace.close' : 'workspace.open')}>
          <HugeiconsIcon icon={SidebarRightIcon} size={16} aria-hidden="true" /><span className="session-header-action-label">{t('workspace.title')}</span>
        </Button>}
      </>}>
      <SessionStatusBadge status={status} />
    </PageHeader>
  )
}
