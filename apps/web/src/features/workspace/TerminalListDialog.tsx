/**
 * [INPUT]: 依赖目标 runtime 的活动终端列表、当前工作台路由与显式结束操作。
 * [OUTPUT]: 展示占用终端的会话，并提供跳转及确认结束入口。
 * [POS]: 终端配额的用户操作入口；不自动结束最旧实例。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
import { useEffect, useState, useSyncExternalStore } from 'react'
import { useNavigate } from 'react-router'
import { useTranslation } from 'react-i18next'
import type { TerminalList, TerminalState } from '@monkeyai/protocol'
import { Button } from '@monkeyai/ui/components/button'
import { Dialog, DialogContent, DialogHeader, DialogTitle } from '@monkeyai/ui/components/dialog'
import { clientTerminals } from '@/services/terminal/index.ts'
import { friendlyError } from '@/shared/errors'

export function TerminalListDialog({ open, onOpenChange }: { open: boolean; onOpenChange(open: boolean): void }) {
  const { t } = useTranslation(), navigate = useNavigate()
  const [list, setList] = useState<TerminalList | null>(null)
  const [error, setError] = useState<unknown>(null)
  const [confirm, setConfirm] = useState<TerminalState | null>(null)
  const [busy, setBusy] = useState(false)
  const [revision, setRevision] = useState(0)
  const support = useSyncExternalStore(clientTerminals.subscribe, clientTerminals.snapshot)
  useEffect(() => {
    if (!open) { setConfirm(null); return }
    let active = true
    let timer: ReturnType<typeof setTimeout> | undefined
    setError(null)
    setList(previous => previous?.runtimeInstanceId === support?.runtimeInstanceId ? previous : null)
    void clientTerminals.list().then(value => {
      if (!active) return
      setList(value)
      if (value.items.some(item => (item.state === 'starting' || item.state === 'closing') && !item.lastError)) timer = setTimeout(() => setRevision(current => current + 1), 500)
    }, failure => { if (active) setError(failure) })
    return () => { active = false; clearTimeout(timer) }
  }, [open, revision, support?.runtimeInstanceId])
  const end = async (item: TerminalState) => {
    if (!item.terminalId) return
    setBusy(true)
    try { await clientTerminals.end({ sessionId: item.sessionId, runtimeInstanceId: item.runtimeInstanceId, terminalId: item.terminalId }); setConfirm(null); setRevision(value => value + 1) }
    catch (failure) { setError(failure) }
    finally { setBusy(false) }
  }
  return <Dialog open={open} onOpenChange={onOpenChange}>
    <DialogContent>
      <DialogHeader><DialogTitle>{t('workspace.terminal.running')}</DialogTitle></DialogHeader>
      {list && <p className="text-xs text-muted-foreground">{t('workspace.terminal.usage', { count: list.activeCount, max: list.maxTerminals })}</p>}
      <div className="max-h-80 space-y-2 overflow-auto">
        {list?.items.map(item => <div key={item.terminalId} className="flex items-center gap-2 rounded-md border p-2">
          <button type="button" className="min-w-0 flex-1 text-left" onClick={() => { onOpenChange(false); void navigate('/sessions/' + encodeURIComponent(item.sessionId)) }}>
            <span className="block truncate text-sm"><bdi>{item.title || item.shell || item.sessionId}</bdi></span>
            <span className="block truncate text-xs text-muted-foreground"><bdi>{item.cwd}</bdi></span>
            {item.controller && <span className="block truncate text-xs text-muted-foreground">{t('workspace.terminal.controller', { name: item.controller.name })}</span>}
          </button>
          <span className="text-xs text-muted-foreground">{t('workspace.terminal.phase.' + item.state)}</span>
          <Button variant="ghost" size="xs" disabled={busy} onClick={() => setConfirm(item)}>{t('workspace.terminal.end')}</Button>
        </div>)}
        {list?.items.length === 0 && <p className="text-sm text-muted-foreground">{t('workspace.terminal.noneRunning')}</p>}
      </div>
      {error != null && <p role="alert" className="text-sm text-destructive">{friendlyError(error, t)}</p>}
      {confirm && <div role="alert" className="space-y-2 rounded-md border p-3 text-sm">
        <p>{t('workspace.terminal.endHint')}</p>
        <div className="flex justify-end gap-2"><Button variant="ghost" size="sm" disabled={busy} onClick={() => setConfirm(null)}>{t('common.cancel')}</Button><Button size="sm" disabled={busy} onClick={() => void end(confirm)}>{t('workspace.terminal.end')}</Button></div>
      </div>}
      <Button variant="ghost" size="sm" onClick={() => setRevision(value => value + 1)}>{t('workspace.terminal.refreshList')}</Button>
    </DialogContent>
  </Dialog>
}
