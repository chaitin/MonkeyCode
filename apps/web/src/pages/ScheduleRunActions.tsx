/**
 * [INPUT]: 依赖运行记录、任务修订入口与确认对话框。
 * [OUTPUT]: 提供记录菜单、删除和人工核查操作。
 * [POS]: 工作台在用户确认后提交变更并刷新当前列表。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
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

export function useRunActions(refresh: () => Promise<void>, afterRemove: (r: Run) => void) {
  const {t, i18n} = useTranslation()
  const [target, select] = useState<{run: Run; review: boolean} | null>(null), [busy, setBusy] = useState(false)
  const lock = useRef(false)
  async function submit(r: Run, review: boolean) {
    if (lock.current) return
    lock.current = true
    setBusy(true)
    try {
      if (review) await scheduleRequest('review', {id:r.id})
      else await scheduleRequest('removeRun', {id: r.plan, run: r.id})
      select(null)
      if (!review) afterRemove(r)
      toast(t(review ? 'schedule.reviewed' : 'schedule.removedRun'))
    } catch (e) {
      toast.error(t(scheduleWriteError(e)))
    } finally {
      await refresh()
      lock.current = false
      setBusy(false)
    }
  }
  const action = target?.review ? 'schedule.reviewRun' : 'schedule.removeRun'
  const dialog = target && <Dialog open onOpenChange={open => {if (!open && !lock.current) select(null)}}>
    <DialogContent className="schedule-confirm-dialog" showCloseButton={false}>
      <DialogTitle>{t(action)}</DialogTitle>
      <DialogDescription>{t(target.review ? 'schedule.confirmReview' : 'schedule.confirmRemoveRun', {name: target.run.name, time: dateText(target.run.due, i18n.language)})}</DialogDescription>
      <div className="schedule-confirm">
        <button disabled={busy} onClick={() => select(null)}>{t('schedule.cancel')}</button>
        <button disabled={busy} onClick={() => void submit(target.run, target.review)}>{t(action)}</button>
      </div>
    </DialogContent>
  </Dialog>
  return {ask: (run: Run) => select({run, review:false}), review: (run: Run) => select({run, review:true}), dialog}
}
