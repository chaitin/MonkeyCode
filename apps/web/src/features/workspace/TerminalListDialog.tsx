/**
 * [INPUT]: 依赖目标 runtime 的活动终端列表、工作区面板状态、当前工作台路由与显式结束操作。
 * [OUTPUT]: 用紧凑列表展示终端、所属对话与状态；跳转时展开对应终端面板，结束失败可在当前行重试。
 * [POS]: 终端配额的用户操作入口；不自动结束最旧实例。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
import { useEffect, useState, useSyncExternalStore } from 'react'
import { useNavigate } from 'react-router'
import { useTranslation } from 'react-i18next'
import type { TerminalList, TerminalState } from '@monkeyai/protocol'
import { HugeiconsIcon } from '@hugeicons/react'
import { CommandLineIcon, RefreshIcon, StopIcon, ArrowUpRight01Icon } from '@hugeicons/core-free-icons'
import { Tooltip, TooltipContent, TooltipTrigger } from '@monkeyai/ui/components/tooltip'
import { Spinner } from '@monkeyai/ui/components/spinner'
import { Button } from '@monkeyai/ui/components/button'
import { Dialog, DialogContent, DialogHeader, DialogTitle, DialogDescription } from '@monkeyai/ui/components/dialog'
import { clientTerminals } from '@/services/terminal/index.ts'
import { friendlyError } from '@/shared/errors'
import { workspaceName } from '@/shared/workspace-path'
import { useWorkspacePanel } from './store'
import './terminal.css'

export function TerminalListDialog({ accountId, open, onOpenChange }: { accountId: string; open: boolean; onOpenChange(open: boolean): void }) {
  const { t } = useTranslation(), navigate = useNavigate()
  const [list, setList] = useState<TerminalList | null>(null)
  const [error, setError] = useState<unknown>(null)
  const [confirm, setConfirm] = useState<TerminalState | null>(null)
  const [busy, setBusy] = useState(false)
  const [loading, setLoading] = useState(true)
  const [revision, setRevision] = useState(0)
  const support = useSyncExternalStore(clientTerminals.subscribe, clientTerminals.snapshot)
  useEffect(() => {
    if (!open) { setConfirm(null); return }
    let active = true
    let timer: ReturnType<typeof setTimeout> | undefined
    setError(null)
    setLoading(true)
    setList(previous => previous?.runtimeInstanceId === support?.runtimeInstanceId ? previous : null)
    void clientTerminals.list().then(value => {
      if (!active) return
      setLoading(false)
      setList(value)
      if (value.items.some(item => (item.state === 'starting' || item.state === 'closing') && !item.lastError)) timer = setTimeout(() => setRevision(current => current + 1), 500)
    }, failure => { if (active) { setError(failure); setLoading(false) } })
    return () => { active = false; clearTimeout(timer) }
  }, [open, revision, support?.runtimeInstanceId])
  const end = async (item: TerminalState) => {
    if (!item.terminalId) return
    setBusy(true)
    setError(null)
    try { await clientTerminals.end({ sessionId: item.sessionId, runtimeInstanceId: item.runtimeInstanceId, terminalId: item.terminalId }); setConfirm(null); setRevision(value => value + 1) }
    catch (failure) { setError(failure) }
    finally { setBusy(false) }
  }
  const select = async (item: TerminalState) => {
    setBusy(true)
    setError(null)
    try {
      const scope = { accountId, sessionId: item.sessionId }
      const workspace = clientTerminals.workspace(scope)
      await workspace.refresh(); workspace.select(item.slot ?? 0)
      await navigate('/sessions/' + encodeURIComponent(item.sessionId))
      const panel = useWorkspacePanel.getState()
      panel.restore(scope)
      panel.showTool(scope, 'terminal')
      onOpenChange(false)
    } catch (failure) { setError(failure) }
    finally { setBusy(false) }
  }
  return <Dialog open={open} onOpenChange={value => { if (!busy) onOpenChange(value) }}>
    <DialogContent className="terminal-list-dialog" closeLabel={t('common.close')}>
      <DialogHeader className="terminal-list-heading">
        <DialogTitle>{t('workspace.terminal.running')}</DialogTitle>
        <DialogDescription>{list ? t('workspace.terminal.usage', { count: list.activeCount, max: list.maxTerminals }) : t('workspace.terminal.listHint')}</DialogDescription>
      </DialogHeader>
      <div className="terminal-list-toolbar"><span>{t('workspace.terminal.deviceTerminals')}</span><Tooltip>
        <TooltipTrigger render={<Button variant="ghost" size="icon-xs" disabled={loading || busy} aria-label={t('workspace.terminal.refreshList')} onClick={() => setRevision(value => value + 1)} />}><HugeiconsIcon icon={RefreshIcon} size={14} className={loading ? 'motion-safe:animate-spin' : undefined} /></TooltipTrigger>
        <TooltipContent>{t('workspace.terminal.refreshList')}</TooltipContent>
      </Tooltip></div>
      <ul className="terminal-list" aria-busy={loading}>
        {!list && loading && <li className="terminal-list-empty" role="status"><Spinner className="size-4" />{t('session.loading')}</li>}
        {list?.items.map(item => {
          const name = `${workspaceName(item.shell || t('workspace.tabs.terminal'))} ${(item.slot ?? 0) + 1}`
          const confirming = confirm?.terminalId === item.terminalId
          return <li key={item.terminalId} className="terminal-list-row" data-confirming={confirming || undefined}>
            <div className="terminal-list-entry">
              <span className="terminal-list-icon"><HugeiconsIcon icon={CommandLineIcon} size={18} /></span>
              <Tooltip>
                <TooltipTrigger render={<button type="button" className="terminal-list-target" disabled={busy} onClick={() => void select(item)} />}>
                  <span className="terminal-list-name">{name}<span className="terminal-list-phase" data-phase={item.state}><i />{t('workspace.terminal.phase.' + item.state)}</span></span>
                  <span className="terminal-list-session">{item.title || t('workspace.terminal.untitledSession')}</span>
                </TooltipTrigger>
                <TooltipContent side="bottom" align="start" className="max-w-80 break-all">{item.cwd}{item.controller && <span className="block mt-1">{t('workspace.terminal.controller', { name: item.controller.name })}</span>}</TooltipContent>
              </Tooltip>
              <Tooltip>
                <TooltipTrigger render={<Button variant="ghost" size="icon-sm" aria-label={t('workspace.terminal.openTerminal', { name })} disabled={busy} onClick={() => void select(item)} />}><HugeiconsIcon icon={ArrowUpRight01Icon} size={15} /></TooltipTrigger>
                <TooltipContent>{t('workspace.terminal.openTerminal', { name })}</TooltipContent>
              </Tooltip>
              <Tooltip>
                <TooltipTrigger render={<Button variant="ghost" size="icon-sm" className="terminal-list-stop" aria-label={t('workspace.terminal.endNamed', { name })} disabled={busy || item.state === 'closing' && !item.lastError} onClick={() => setConfirm(item)} />}><HugeiconsIcon icon={StopIcon} size={14} /></TooltipTrigger>
                <TooltipContent>{t('workspace.terminal.endNamed', { name })}</TooltipContent>
              </Tooltip>
            </div>
            {item.lastError && <p className="terminal-list-row-error" role="alert">{friendlyError(item.lastError, t)}</p>}
            {confirming && <div className="terminal-list-confirm" role="alert">
              <p>{t('workspace.terminal.endHint')}</p>
              <div><Button variant="ghost" size="xs" disabled={busy} onClick={() => setConfirm(null)}>{t('common.cancel')}</Button><Button variant="destructive" size="xs" disabled={busy} onClick={() => void end(item)}>{busy ? <Spinner className="size-3" /> : null}{t('workspace.terminal.end')}</Button></div>
            </div>}
          </li>
        })}
        {list?.items.length === 0 && <li className="terminal-list-empty"><HugeiconsIcon icon={CommandLineIcon} size={24} /><p>{t('workspace.terminal.noneRunning')}</p></li>}
      </ul>
      {error != null && <p role="alert" className="terminal-list-error">{friendlyError(error, t)}</p>}
    </DialogContent>
  </Dialog>
}
