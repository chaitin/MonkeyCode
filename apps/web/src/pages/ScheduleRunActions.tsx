import { useRef, useState, type ReactNode } from 'react'
import { useTranslation } from 'react-i18next'
import { toast } from 'sonner'
import { HugeiconsIcon } from '@hugeicons/react'
import { MoreHorizontalIcon } from '@hugeicons/core-free-icons'
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger } from '@monkeyai/ui/components/dropdown-menu'
import { Dialog, DialogContent, DialogDescription, DialogTitle } from '@monkeyai/ui/components/dialog'
import { dateText, scheduleRequest, scheduleWriteError, type Run } from '@/features/schedules/data'

export function ScheduleActionsMenu({name, run, onRemove, children}: {
  name: string; run?: Run; onRemove?: (run: Run) => void; children?: ReactNode
}) {
  const {t, i18n} = useTranslation()
  if (!children && !(onRemove && run?.removable)) return null
  const label = [t('schedule.menu'), name, run && dateText(run.due, i18n.language)].filter(Boolean).join(' · ')
  return <DropdownMenu>
    <DropdownMenuTrigger className="schedule-more" aria-label={label}><HugeiconsIcon icon={MoreHorizontalIcon} size={17}/></DropdownMenuTrigger>
    <DropdownMenuContent align="end">
      {onRemove && run?.removable && <DropdownMenuItem onClick={() => onRemove(run)}>{t('schedule.removeRun')}</DropdownMenuItem>}
      {children}
    </DropdownMenuContent>
  </DropdownMenu>
}

export function useRunRemoval(refresh: () => Promise<void>, afterRemove: (r: Run) => void) {
  const {t, i18n} = useTranslation()
  const [target, select] = useState<Run | null>(null), [busy, setBusy] = useState(false)
  const lock = useRef(false)
  async function remove(r: Run) {
    if (lock.current) return
    lock.current = true
    setBusy(true)
    try {
      await scheduleRequest('removeRun', {id: r.plan, run: r.id})
      select(null)
      afterRemove(r)
      toast(t('schedule.removedRun'))
    } catch (e) {
      toast.error(t(scheduleWriteError(e)))
    } finally {
      await refresh()
      lock.current = false
      setBusy(false)
    }
  }
  const dialog = target && <Dialog open onOpenChange={open => {if (!open && !lock.current) select(null)}}>
    <DialogContent className="schedule-confirm-dialog" showCloseButton={false}>
      <DialogTitle>{t('schedule.removeRun')}</DialogTitle>
      <DialogDescription>{t('schedule.confirmRemoveRun', {name: target.name, time: dateText(target.due, i18n.language)})}</DialogDescription>
      <div className="schedule-confirm">
        <button disabled={busy} onClick={() => select(null)}>{t('schedule.cancel')}</button>
        <button disabled={busy} onClick={() => void remove(target)}>{t('schedule.removeRun')}</button>
      </div>
    </DialogContent>
  </Dialog>
  return {ask: select, dialog}
}
