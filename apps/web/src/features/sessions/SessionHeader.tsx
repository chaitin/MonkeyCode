/**
 * [INPUT]: 依赖会话摘要、任务状态、页面标题与页面传入的工具和关闭入口。
 * [OUTPUT]: 提供 SessionHeader，展示标题、状态、子任务和当前会话的纯图标工具入口；关闭对话的叉排在页头最右侧，不盖住子任务。
 * [POS]: 会话头部展示层；面板可用性由页面决定，不自行选择执行设备。
 * 页头将任务清单的同步状态和读取错误交给子任务入口。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
import type { ReactNode } from 'react'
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
  session: Pick<SessionView, 'id' | 'title' | 'cwd' | 'isDefaultWorkspace' | 'status' | 'ask' | 'question' | 'files' | 'tasks' | 'stateError' | 'historyError'>
  taskDetailsPending?: boolean
  tools?: ReactNode
  closeAction?: ReactNode
  projectName?: string
  awaitingInput?: boolean
  /** 右栏浏览器、工作区的状态与入口；由页面接线，头部不直接依赖工作区 feature */
  browser?: { visible: boolean; toggle(): void }
  workspace?: { visible: boolean; toggle(): void }
  /** 设计对话栏不放收起聊天列表的入口，避免和收起对话框混在一起 */
  sidebarTrigger?: boolean
}

export function SessionHeader({ session, taskDetailsPending, projectName, awaitingInput = false, browser, workspace, tools, closeAction, sidebarTrigger = true }: SessionHeaderProps) {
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
        <SubagentMenu sessionId={session.id} tasks={session.tasks} pending={taskDetailsPending} error={session.stateError || session.historyError} />
        {tools}
        {!tools && browser && <Button variant="ghost" size="sm" className="session-header-action gap-1.5 text-sm text-muted-foreground" onClick={browser.toggle} aria-expanded={browser.visible} aria-label={t(browser.visible ? 'workspace.browser.close' : 'workspace.browser.open')} title={t(browser.visible ? 'workspace.browser.close' : 'workspace.browser.open')}>
          <HugeiconsIcon icon={Globe02Icon} size={16} aria-hidden="true" /><span className="session-header-action-label">{t('workspace.tabs.browser')}</span>
        </Button>}
        {!tools && workspace && <Button variant="ghost" size="sm" className="session-header-action gap-1.5 text-sm text-muted-foreground" onClick={workspace.toggle} aria-expanded={workspace.visible} aria-label={t(workspace.visible ? 'workspace.close' : 'workspace.open')} title={t(workspace.visible ? 'workspace.close' : 'workspace.open')}>
          <HugeiconsIcon icon={SidebarRightIcon} size={16} aria-hidden="true" /><span className="session-header-action-label">{t('workspace.title')}</span>
        </Button>}
        {closeAction}
      </>}>
      <SessionStatusBadge status={status} />
    </PageHeader>
  )
}
