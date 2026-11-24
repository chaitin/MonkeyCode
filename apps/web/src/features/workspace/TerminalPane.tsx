/**
 * [INPUT]: 依赖终端标签服务、单终端显示器、共享菜单、对话框与 Tooltip。
 * [OUTPUT]: 提供终端标签、新建、选中及确认关闭；标签与加号位于终端面板内，退出后保留输出。
 * [POS]: workspace 终端入口；标签归当前对话，进程归目标 runtime。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
import { useEffect, useMemo, useRef, useState, useSyncExternalStore } from 'react'
import { useTranslation } from 'react-i18next'
import type { WorkspaceScope } from '@monkeyai/host-bridge'
import { HugeiconsIcon } from '@hugeicons/react'
import { Add01Icon, Cancel01Icon, MoreHorizontalIcon, ComputerTerminal01Icon } from '@hugeicons/core-free-icons'
import { Button } from '@monkeyai/ui/components/button'
import { Dialog, DialogContent, DialogHeader, DialogTitle } from '@monkeyai/ui/components/dialog'
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger } from '@monkeyai/ui/components/dropdown-menu'
import { Tooltip, TooltipContent, TooltipTrigger } from '@monkeyai/ui/components/tooltip'
import { clientTerminals } from '@/services/terminal/index.ts'
import type { TerminalSession } from '@/services/terminal/client'
import { notifyError } from '@/shared/notify-error'
import { friendlyError } from '@/shared/errors'
import { TerminalSessionPane } from './TerminalSessionPane'
import { TerminalListDialog } from './TerminalListDialog'
import type { WorkspaceTerminalDisplay } from './terminal-display'
import './terminal.css'

const TAB_STATUS_INTERVAL = 3000

export function TerminalPane({ scope, active }: { scope: WorkspaceScope; active: boolean }) {
  const { t } = useTranslation()
  const workspace = useMemo(() => clientTerminals.workspace(scope), [scope.accountId, scope.sessionId])
  const tabs = useSyncExternalStore(workspace.subscribe, workspace.snapshot)
  const support = useSyncExternalStore(clientTerminals.subscribe, clientTerminals.snapshot)
  const [listOpen, setListOpen] = useState(false)
  const [closing, setClosing] = useState<{ slot: number; terminalId?: string } | null>(null)
  const [busy, setBusy] = useState(false)
  const [failure, setFailure] = useState<unknown>(null)
  const entry = tabs.active === null ? null : workspace.entry(tabs.active)
  useEffect(() => {
    if (!active || !support) return
    let pending = false
    const refresh = async (report: boolean) => {
      if (pending || document.visibilityState === 'hidden') return
      pending = true
      try { await workspace.refresh() } catch (error) { if (report) notifyError(error) }
      finally { pending = false }
    }
    void refresh(true)
    const timer = setInterval(() => void refresh(false), TAB_STATUS_INTERVAL)
    return () => clearInterval(timer)
  }, [workspace, active, support])
  useEffect(() => { setClosing(null); setFailure(null) }, [workspace, support?.runtimeInstanceId])
  const create = () => { void workspace.create().catch(error => notifyError(error)) }
  const close = async (slot: number, terminalId?: string) => {
    setBusy(true); setFailure(null)
    try { await workspace.close(slot, terminalId); setClosing(null) }
    catch (error) { setFailure(error); setClosing({ slot, terminalId }) }
    finally { setBusy(false) }
  }
  const requestClose = (slot: number) => {
    const state = workspace.entry(slot).snapshot()
    if (!state.stale && (!state.info || ['starting', 'running', 'closing'].includes(state.info.state))) { setFailure(null); setClosing({ slot, terminalId: state.info?.terminalId }) }
    else void close(slot, state.info?.terminalId)
  }
  const canAdd = Boolean(support) && tabs.slots.length < (support?.multiplePerSession ? 8 : 1)
  const actions = entry && <TerminalActions entry={entry} onList={() => setListOpen(true)} />
  const controls = <>
      <div className="design-browser-tab-list" role="tablist" aria-label={t('workspace.tabs.terminal')} onKeyDown={event => {
        if (!['ArrowLeft', 'ArrowRight', 'Home', 'End'].includes(event.key)) return
        const index = tabs.slots.indexOf(tabs.active ?? 0)
        const next = event.key === 'Home' ? 0 : event.key === 'End' ? tabs.slots.length - 1 : (index + (event.key === 'ArrowRight' ? 1 : -1) + tabs.slots.length) % tabs.slots.length
        const slot = tabs.slots[next]
        if (slot === undefined) return
        event.preventDefault(); workspace.select(slot)
        event.currentTarget.querySelectorAll<HTMLButtonElement>('[role="tab"]')[next]?.focus()
      }}>
        {tabs.slots.map(slot => <TerminalTab key={slot} entry={workspace.entry(slot)} selected={slot === tabs.active} disabled={tabs.creating || busy} onSelect={() => workspace.select(slot)} onClose={() => requestClose(slot)} />)}
      </div>
      <Tooltip><TooltipTrigger render={<Button variant="ghost" size="icon-xs" aria-label={t('workspace.terminal.new')} hidden={!tabs.slots.length} disabled={!canAdd || tabs.creating} onClick={create} />}><HugeiconsIcon icon={Add01Icon} size={16} /></TooltipTrigger><TooltipContent>{t(support && !support.multiplePerSession ? 'workspace.terminal.requiresUpdate' : 'workspace.terminal.new')}</TooltipContent></Tooltip>
  </>
  return <div className="workspace-terminal-pane">
    <div className="workspace-browser-tabs workspace-terminal-tabs">{controls}{actions}</div>
    {entry ? <TerminalSessionPane key={tabs.active} scope={scope} entry={entry} active={active} /> : <div className="workspace-terminal-empty"><HugeiconsIcon icon={ComputerTerminal01Icon} size={28} /><p>{t('workspace.terminal.empty')}</p><Button variant="secondary" size="sm" disabled={!support || tabs.creating} onClick={create}>{t('workspace.terminal.new')}</Button></div>}
    <Dialog open={closing !== null} onOpenChange={open => { if (!open && !busy) setClosing(null) }}>
      <DialogContent><DialogHeader><DialogTitle>{t('workspace.terminal.closeTitle', { number: (closing?.slot ?? 0) + 1 })}</DialogTitle></DialogHeader><p className="text-sm text-muted-foreground">{t('workspace.terminal.endHint')}</p>{failure != null && <p role="alert" className="text-sm text-destructive">{friendlyError(failure, t)}</p>}<div className="flex justify-end gap-2"><Button variant="ghost" disabled={busy} onClick={() => setClosing(null)}>{t('common.cancel')}</Button><Button disabled={busy} onClick={() => { if (closing !== null) void close(closing.slot, closing.terminalId) }}>{t('workspace.terminal.end')}</Button></div></DialogContent>
    </Dialog>
    <TerminalListDialog accountId={scope.accountId} open={listOpen} onOpenChange={setListOpen} />
  </div>
}

function TerminalTab({ entry, selected, disabled, onSelect, onClose }: { entry: TerminalSession; selected: boolean; disabled: boolean; onSelect(): void; onClose(): void }) {
  const { t } = useTranslation()
  const element = useRef<HTMLButtonElement>(null)
  const state = useSyncExternalStore(entry.subscribe, entry.snapshot)
  const display = entry.display as WorkspaceTerminalDisplay | null
  const title = useSyncExternalStore(listener => display?.subscribeTitle(listener) ?? (() => {}), () => display?.title ?? '')
  const number = (entry.scope.slot ?? 0) + 1
  const label = `${state.info?.shell || t('workspace.tabs.terminal')} ${number}`
  const ended = state.stale || state.info && ['exited', 'closed', 'failed'].includes(state.info.state)
  const status = ended ? (state.info?.exitCode === undefined ? t('workspace.terminal.endedShort') : t('workspace.terminal.exitStatus', { code: state.info.exitCode })) : state.info?.state === 'closing' ? t('workspace.terminal.phase.closing') : ''
  useEffect(() => { if (selected) element.current?.scrollIntoView?.({ block: 'nearest', inline: 'nearest' }) }, [selected])
  return <div className={`design-browser-tab${selected ? ' is-active' : ''}`}>
    <Tooltip><TooltipTrigger render={<button ref={element} type="button" role="tab" aria-selected={selected} tabIndex={selected ? 0 : -1} className="design-browser-tab-main" onClick={onSelect} />}><HugeiconsIcon icon={ComputerTerminal01Icon} size={14} /><span>{label}</span>{status && <small>{status}</small>}</TooltipTrigger><TooltipContent className="max-w-80 break-all">{title || state.info?.cwd || label}{status && <div>{status}</div>}</TooltipContent></Tooltip>
    <Tooltip><TooltipTrigger render={<button type="button" className="design-browser-tab-close" disabled={disabled} aria-label={t('workspace.terminal.closeTitle', { number })} onClick={onClose} />}><HugeiconsIcon icon={Cancel01Icon} size={12} /></TooltipTrigger><TooltipContent>{t('workspace.terminal.closeTitle', { number })}</TooltipContent></Tooltip>
  </div>
}

function TerminalActions({ entry, onList }: { entry: TerminalSession; onList(): void }) {
  const { t } = useTranslation()
  const state = useSyncExternalStore(entry.subscribe, entry.snapshot)
  useEffect(() => { if (state.activeLimitReached) onList() }, [state.activeLimitReached])
  return <div className="workspace-terminal-actions">
    {!state.controlling && state.phase === 'ready' && state.info?.state === 'running' && <Button variant="ghost" size="xs" onClick={() => entry.claim()}>{t('workspace.terminal.claim')}</Button>}
    <DropdownMenu><DropdownMenuTrigger render={<Button variant="ghost" size="icon-xs" aria-label={t('workspace.browser.more')} title={t('workspace.browser.more')} />}><HugeiconsIcon icon={MoreHorizontalIcon} size={16} /></DropdownMenuTrigger><DropdownMenuContent align="end"><DropdownMenuItem onClick={() => (entry.display as WorkspaceTerminalDisplay | null)?.terminal.clear()}>{t('workspace.terminal.clear')}</DropdownMenuItem><DropdownMenuItem onClick={onList}>{t('workspace.terminal.running')}</DropdownMenuItem></DropdownMenuContent></DropdownMenu>
  </div>
}
