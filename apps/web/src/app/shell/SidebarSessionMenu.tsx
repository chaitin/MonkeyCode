/**
 * [INPUT]: 依赖会话操作、本机请求日志查询、宿主文件定位接口与侧栏的当前菜单目标。
 * [OUTPUT]: 提供 SidebarSessionMenu；仅在本机桌面的会话菜单打开时核对日志开关，点击后定位对应文件。
 * [POS]: 侧栏三个点与右键菜单共享条目；父侧栏持有选择、重命名和删除弹窗。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
import { useEffect, useState } from 'react'
import { useTranslation } from 'react-i18next'
import { toast } from 'sonner'
import { HugeiconsIcon } from '@hugeicons/react'
import { Archive02Icon, ArchiveRestoreIcon, CheckmarkSquare02Icon, Delete02Icon, Edit02Icon, FileSearchIcon, FolderOpenIcon, PinIcon, PinOffIcon } from '@hugeicons/core-free-icons'
import { DropdownMenuItem, DropdownMenuSeparator } from '@monkeyai/ui/components/dropdown-menu'
import { useSessions, type SessionSummary } from '@/features/sessions/store'
import { isArchived } from '@/features/sessions/session-groups'
import { useSettings } from '@/features/settings/store'
import { host, windowTarget } from '@/services/host'
import { notifyError } from '@/shared/notify-error'
import { isSessionSelectable } from './SessionSidebarItem'

function RequestLogItem({ sessionId }: { sessionId: string }) {
  const { t } = useTranslation()
  const read = useSettings(s => s.getRequestLogging)
  const [enabled, setEnabled] = useState(false)
  useEffect(() => {
    let active = true
    void read().then(status => { if (active) setEnabled(status.enabled && !status.error) }, () => {
      // 旧运行时缺少此查询，普通会话菜单仍可使用。
      if (active) setEnabled(false)
    })
    return () => { active = false }
  }, [read])
  const reveal = async () => {
    const status = await read(sessionId)
    if (status.error) throw new Error(status.error)
    if (!status.enabled) { toast.info(t('settings.diagnostics.requestLoggingOff')); return }
    if (!status.path) { toast.info(t('settings.diagnostics.noRequestLog')); return }
    await host.revealInFolder(status.path)
  }
  return enabled && <DropdownMenuItem onClick={() => void reveal().catch(error => notifyError(error))}>
    <HugeiconsIcon icon={FileSearchIcon} size={16} />
    {t('settings.diagnostics.revealRequestLog')}
  </DropdownMenuItem>
}

export function SidebarSessionMenu({ session, open, selected, onRename, onSelect, onDelete }: {
  session: SessionSummary
  open: boolean
  selected: boolean
  onRename(): void
  onSelect(): void
  onDelete(): void
}) {
  const { t } = useTranslation()
  const archived = isArchived(session)
  const selectable = isSessionSelectable(session)
  return <>
    <DropdownMenuItem onClick={onRename}>
      <HugeiconsIcon icon={Edit02Icon} size={16} />
      {t('nav.rename')}
    </DropdownMenuItem>
    <DropdownMenuItem onClick={() => void host.revealInFolder(session.cwd)}>
      <HugeiconsIcon icon={FolderOpenIcon} size={16} />
      {t('nav.revealWorkspace')}
    </DropdownMenuItem>
    {open && host.kind === 'electron' && windowTarget()?.transport !== 'relay' && <RequestLogItem sessionId={session.id} />}
    <DropdownMenuSeparator />
    {!archived && <DropdownMenuItem onClick={() => void useSessions.getState().setPinned(session.id, !session.pinned).catch(error => notifyError(error, t('nav.pinFailed')))}>
      <HugeiconsIcon icon={session.pinned ? PinOffIcon : PinIcon} size={16} />
      {t(session.pinned ? 'nav.unpin' : 'nav.pin')}
    </DropdownMenuItem>}
    <DropdownMenuItem onClick={() => void useSessions.getState().setArchived(session.id, !archived).catch(error => notifyError(error, t('nav.archiveFailed')))}>
      <HugeiconsIcon icon={archived ? ArchiveRestoreIcon : Archive02Icon} size={16} />
      {t(archived ? 'nav.unarchive' : 'nav.archive')}
    </DropdownMenuItem>
    <DropdownMenuItem disabled={!selectable} title={t('nav.selectHint')} onClick={onSelect}>
      <HugeiconsIcon icon={CheckmarkSquare02Icon} size={16} />
      {t(selected ? 'nav.deselect' : 'nav.selectMore')}
    </DropdownMenuItem>
    <DropdownMenuSeparator />
    <DropdownMenuItem variant="destructive" disabled={!selectable} onClick={onDelete}>
      <HugeiconsIcon icon={Delete02Icon} size={16} />
      {t('nav.delete')}
    </DropdownMenuItem>
  </>
}
