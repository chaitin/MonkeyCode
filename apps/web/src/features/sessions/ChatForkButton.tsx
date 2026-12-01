import { useRef, useState } from 'react'
import { useTranslation } from 'react-i18next'
import { useNavigate } from 'react-router'
import { Button } from '@monkeyai/ui/components/button'
import { Dialog, DialogContent, DialogTitle } from '@monkeyai/ui/components/dialog'
import { connect } from '@/services/acp'
import { windowTarget } from '@/services/host'
import { deviceKey } from '@monkeyai/protocol'
import { confirmedCreateFailure, acknowledgeOperation } from '@/services/acp/operations'
import { errorMessage } from '@/shared/errors'
import { useSessions } from './store'

export function ChatForkButton({ source, answer }: { source: string; answer: string }) {
  const { t } = useTranslation()
  const navigate = useNavigate()
  const [open, setOpen] = useState(false)
  const [git, setGit] = useState(false)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const lock = useRef(false)
  const destinations = ['shared', 'worktree'] as const
  const slotFor = (mode: 'shared' | 'worktree') => {
    const target = windowTarget()
    return 'chat-fork:' + JSON.stringify([target ? deviceKey(target) : 'local', source, answer, mode])
  }
  const pendingModes = () => destinations.filter(mode => sessionStorage.getItem(slotFor(mode)))
  const [pending, setPending] = useState<Array<'shared' | 'worktree'>>([])
  const [filtered,setFiltered] = useState(false)
  const inspect = async () => {
    setGit(false); setFiltered(false); setError(''); setOpen(true)
    setPending(pendingModes())
    try { const agent = await connect(); const info = await agent.request<{ forkWorktree?: boolean; forkWorktreeReason?: string }>('_monkeyai/session/workspace', { sessionId: source, checkForkWorktree: true }); setGit(info.forkWorktree === true); setFiltered(info.forkWorktreeReason === 'worktree_checkout_filter_unsupported') } catch { setGit(false) }
  }
  const fork = async (destination: 'shared' | 'worktree') => {
    if (lock.current) return
    lock.current = true; setBusy(true); setError('')
    const slot = slotFor(destination)
    try {
      const existing = sessionStorage.getItem(slot)
      if (!existing && pendingModes().length) return
      const id = await useSessions.getState().forkChat(source, answer, destination, existing ?? crypto.randomUUID(), existing ? undefined : key => sessionStorage.setItem(slot, key))
      await navigate('/sessions/' + encodeURIComponent(id))
      sessionStorage.removeItem(slot)
      setOpen(false)
    }
    catch (cause) {
      if (confirmedCreateFailure(cause)) { sessionStorage.removeItem(slot); await acknowledgeOperation(cause) }
      const reason = errorMessage(cause); setError(sessionStorage.getItem(slot) ? 'unknown' : /fork[_ ](boundary|prefix)/.test(reason) ? 'boundaryMissing' : reason.includes('fork_engine_unsupported') ? 'engineUpgrade' : 'failed')
    }
    finally { lock.current = false; setBusy(false); setPending(pendingModes()) }
  }
  return <><Button type="button" size="icon-xs" variant="ghost" className="message-action" title={t('session.fork.title')} aria-label={t('session.fork.title')} onClick={() => void inspect()}><svg aria-hidden="true" viewBox="0 0 16 16" width="16" height="16" fill="none" stroke="currentColor" strokeWidth="1.5"><path d="M2 11h3c3 0 4-7 7-7h2M10 2l4 2-2 4M8 10l4 3h2" /></svg></Button>
    <Dialog open={open} onOpenChange={next => { if (!lock.current) setOpen(next) }}><DialogContent className="max-w-sm"><DialogTitle>{t('session.fork.title')}</DialogTitle>
      {pending.length ? pending.map(mode => <Button key={mode} className="h-auto min-h-9 min-w-0 max-w-full whitespace-normal py-2 text-start" disabled={busy} onClick={() => void fork(mode)}><span className="min-w-0 [overflow-wrap:anywhere]">{t('session.fork.confirm')} · {t('session.fork.' + mode)}</span></Button>) : destinations.map(mode => <button type="button" key={mode} className="rounded-lg border p-3 text-start focus-visible:ring-2 disabled:opacity-50" disabled={busy || (mode === 'worktree' && !git)} onClick={() => void fork(mode)}><strong>{t('session.fork.' + mode)}</strong><small className="block text-muted-foreground">{t('session.fork.' + (mode === 'worktree' && !git ? (filtered ? 'filtered' : 'unavailable') : mode + 'Hint'))}</small></button>)}
      {error && <p role="alert">{t('session.fork.' + error)}</p>}
    </DialogContent></Dialog></>
}
