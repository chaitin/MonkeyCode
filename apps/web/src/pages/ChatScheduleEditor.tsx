import { useState } from 'react'
import { useTranslation } from 'react-i18next'
import { Dialog, DialogContent, DialogTitle } from '@monkeyai/ui/components/dialog'
import { scheduleRequest, scheduleWriteError, type Plan } from '@/features/schedules/data'

function localInput(at: number) {
  const d = new Date(at)
  return new Date(at - d.getTimezoneOffset() * 60000).toISOString().slice(0,16)
}

export function ChatScheduleEditor({plan, close, saved}: {plan: Plan; close:()=>void; saved:()=>void}) {
  const {t}=useTranslation()
  const [name,setName]=useState(plan.name), [prompt,setPrompt]=useState(plan.prompt)
  const [cron,setCron]=useState(plan.rule.slice(5)), [at,setAt]=useState(plan.at ? localInput(plan.at) : '')
  const [busy,setBusy]=useState(false),[error,setError]=useState('')
  const fixed=plan.rule.startsWith('cron:')
  async function save(){
    if(busy)return
    setBusy(true);setError('')
    try {
      const spec={...plan,name:name.trim(),prompt:prompt.trim(),rule:fixed?'cron:'+cron.trim():plan.rule}
      if(!fixed && at && (!plan.at || at!==localInput(plan.at)))spec.at=new Date(at).getTime()
      await scheduleRequest('save',{id:plan.id,revision:plan.revision,enabled:plan.enabled,spec});saved()
    } catch(e){setError(t(scheduleWriteError(e)))} finally{setBusy(false)}
  }
  return <Dialog open onOpenChange={open=>{if(!open&&!busy)close()}}><DialogContent className="schedule-editor" closeLabel={t('schedule.cancel')}>
    <DialogTitle>{t('schedule.editPlan')} · {t('schedule.fromChat')}</DialogTitle>
    <form className="chat-schedule-form" onSubmit={e=>{e.preventDefault();void save()}}>
      <label>{t('schedule.shortName')}<input required maxLength={48} value={name} onChange={e=>setName(e.target.value)}/></label>
      <label>{t('schedule.taskInstruction')}<textarea required rows={3} value={prompt} onChange={e=>setPrompt(e.target.value)}/></label>
      {fixed?<label>{t('schedule.cronRule')} · {plan.zone}<input required maxLength={256} value={cron} onChange={e=>setCron(e.target.value)}/></label>:
        <label>{t('schedule.localTime')}<input required type="datetime-local" value={at} onChange={e=>setAt(e.target.value)}/></label>}
      {error&&<p role="alert">{error}</p>}
      {plan.expiresAt && <small>{t('schedule.untilDate')} · {new Date(plan.expiresAt).toLocaleString(undefined,{timeZone:plan.zone})} ({plan.zone})</small>}
      <button type="submit" disabled={busy}>{t('schedule.save')}</button>
    </form>
  </DialogContent></Dialog>
}
