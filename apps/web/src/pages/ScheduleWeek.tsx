import { useLayoutEffect, useRef, useState, type ReactNode } from 'react'
import { useTranslation } from 'react-i18next'
import { Popover, PopoverClose, PopoverContent, PopoverTitle, PopoverTrigger } from '@monkeyai/ui/components/popover'
import type { ScheduleAttachment, Occurrence, Plan, PlanSlot } from '@/features/schedules/data'
import { runStatus } from '@/features/schedules/data'
import { FileTypeIcon } from '@/shared/FileTypeIcon'
import { isCustomLabelColor, labelColorStyle } from '@/features/schedules/label-color'
import { ScheduleChevron } from './ScheduleChevron'
import { ruleText } from '@/features/schedules/rule-text'

export function localDay(d: Date, delta=0) { return new Date(d.getFullYear(),d.getMonth(),d.getDate()+delta) }
export function weekStart(d: Date) { return localDay(d,-((d.getDay()+6)%7)) }
export function dateKey(d: Date) { return [d.getFullYear(),String(d.getMonth()+1).padStart(2,'0'),String(d.getDate()).padStart(2,'0')].join('-') }
export function fromDateKey(key: string|null) { const d=new Date((key||'')+'T00:00:00');return Number.isFinite(+d)&&dateKey(d)===key?d:localDay(new Date()) }
export function DateMenu({day,choose}:{day:Date;choose:(d:Date)=>void}) {
  const {t,i18n}=useTranslation(), [open,setOpen]=useState(false), [month,setMonth]=useState(day)
  const first=weekStart(day),last=localDay(first,6),lang=i18n.language
  const format=(d:Date,opts:Intl.DateTimeFormatOptions)=>d.toLocaleDateString(lang,opts)
  const label=lang.startsWith('zh')? (first.getMonth()+1)+'月'+first.getDate()+'日-'+(last.getMonth()!==first.getMonth()?(last.getMonth()+1)+'月':'')+last.getDate()+'日':format(first,{month:'short',day:'numeric'})+' – '+format(last,{month:'short',day:'numeric'})
  return <div className="sw-date"><Popover open={open} onOpenChange={next=>{
    if(next)setMonth(new Date(day.getFullYear(),day.getMonth(),1))
    setOpen(next)
  }}>
    <PopoverTrigger className="sw-range">
      {label}
      <ScheduleChevron />
    </PopoverTrigger>
    <PopoverContent align="start" sideOffset={9} aria-label={t('schedule.chooseDate')} className="sw-month">
      <MonthGrid day={day} month={month} setMonth={setMonth} choose={d=>{choose(d);setOpen(false)}} />
    </PopoverContent>
  </Popover></div>
}

function MonthGrid({day,month,setMonth,choose}:{day:Date;month:Date;setMonth:(d:Date)=>void;choose:(d:Date)=>void}) {
  const {t,i18n}=useTranslation()
  const format=(d:Date,opts:Intl.DateTimeFormatOptions)=>d.toLocaleDateString(i18n.language,opts)
  return <>
    <div className="sw-month-head">
      <button aria-label={t('schedule.prevMonth')} onClick={()=>setMonth(new Date(month.getFullYear(),month.getMonth()-1,1))}>‹</button>
      <strong aria-live="polite">{format(month,{year:'numeric',month:'long'})}</strong>
      <button aria-label={t('schedule.nextMonth')} onClick={()=>setMonth(new Date(month.getFullYear(),month.getMonth()+1,1))}>›</button>
    </div>
    <div className="sw-month-grid">
      {Array.from({length:7},(_,i)=><small key={i}>{format(new Date(2024,0,7+i),{weekday:'narrow'})}</small>)}
      {Array.from({length:42},(_,i)=>{
        const d=localDay(month,i-month.getDay())
        return <button key={+d} data-other={d.getMonth()!==month.getMonth()||undefined} aria-label={format(d,{dateStyle:'full'})} aria-pressed={+d===+day} onClick={()=>choose(d)}>{d.getDate()}</button>
      })}
    </div>
  </>
}

const folderHeight = 108
// 更换卡面不改变时间轴的碰撞阈值。
const singleCardHeight = 80
const bodyLineHeight = 16
function weekItem(event: Occurrence, plan: Plan) {
  const date = new Date(event.due), title = plan.name, body = plan.prompt?.trim()
  const legacyName = plan?.files?.[0]?.split(/[/\\]/).pop()
  const attachment = plan?.attachments?.[0] ?? (legacyName ? {name:legacyName} : undefined)
  // 近邻任务可以收短摘要，但保留首行和附件所需的位置。
  const minHeight = singleCardHeight + (body ? bodyLineHeight + 2 : 0) + (attachment ? 36 : 0)
  return { event, plan, date, title, body, attachment, minHeight, top: (date.getHours()*60 + date.getMinutes())*64/60,
    key: event.plan+':'+event.due, color: plan.color, rule:plan.rule, status:event.runStatus }
}
type WeekItem = ReturnType<typeof weekItem>
type DayEntry = WeekItem & {series?: WeekItem[]}
function groupDay(items: WeekItem[]) {
  const entries: DayEntry[] = [], byPlan = new Map<string, WeekItem[]>()
  for (const item of items.sort((a,b) => a.event.due-b.event.due)) {
    if (item.rule?.startsWith('interval:')) {
      const id = item.event.plan, slots = byPlan.get(id)
      if (slots) slots.push(item)
      else byPlan.set(id,[item])
    } else entries.push(item)
  }
  for (const series of byPlan.values()) {
    const first = series[0]!
    const status = series.reduce<string | undefined>((last, slot) => slot.status ?? last, undefined)
    entries.push(series.length === 1 ? first : {...first, series, status, key:'series:'+first.event.plan})
  }
  const groups: {top: number; bottom: number; items: DayEntry[]}[] = []
  for (const item of entries.sort((a,b) => a.top-b.top || a.event.due-b.event.due)) {
    const last = groups.at(-1)
    if (last && item.top < last.bottom) {
      last.items.push(item)
      // 合并后按文件夹的实际占位重算，后续能单放的卡片不跟着折叠。
      last.bottom = Math.max(last.top + folderHeight, item.top + 4)
    } else groups.push({top:item.top, bottom:item.top + item.minHeight, items:[item]})
  }
  return groups
}
type ItemActions = {open: (item: WeekItem)=>void; menu?: (p:Plan)=>ReactNode; clock:(d:Date)=>string}
function tabStyle(color?: string) {
  if (!isCustomLabelColor(color)) return undefined
  // 不冲淡用户选色，只选择对比度更高的黑字或白字。
  const linear = (offset: number) => {
    const n = parseInt(color.slice(offset,offset+2),16)/255
    return n <= .04045 ? n/12.92 : ((n+.055)/1.055)**2.4
  }
  const luminance = .2126*linear(1) + .7152*linear(3) + .0722*linear(5)
  return {...labelColorStyle(color),color:luminance > .179 ? '#000' : '#fff'}
}
const graphemes = new Intl.Segmenter(undefined, {granularity:'grapheme'})
function tabTitle(title: string) {
  let label = '', length = 0
  for (const {segment} of graphemes.segment(title.trim())) {
    label += segment
    if (++length === 4) break
  }
  return label
}
function CardFile({file}:{file:Pick<ScheduleAttachment,'name'|'preview'>}) {
  const image = file.preview?.image, [failed,setFailed] = useState<string>()
  return <div className="sw-single-file" title={file.name}>
    {image?.startsWith('data:image/jpeg;base64,') && failed !== image
      ? <img src={image} alt="" loading="lazy" draggable={false} onError={()=>setFailed(image)}/>
      : <span className="sw-single-file-icon"><FileTypeIcon path={file.name} variant="attachment"/></span>}
    <div><bdi>{file.name}</bdi>{file.preview?.text && <small>{file.preview.text}</small>}</div>
  </div>
}
function SlotMark({status}:{status?:string}) {
  const {t}=useTranslation(), label=status ? t('schedule.'+status) : undefined
  return <span className="sw-slot-mark" data-status={status} role={status?'img':undefined} aria-label={label} title={label} aria-hidden={!status || undefined}/>
}
function WeekCard({item,nextTop,now,open,menu,clock}: ItemActions & {item:DayEntry;nextTop:number;now:number}) {
  const {t,i18n}=useTranslation()
  const {event,plan,title,date,body,attachment}=item
  const series=item.series, cadence=item.rule?.startsWith('interval:') ? ruleText(item.rule,i18n.language,t) : ''
  const time=series ? t('schedule.dayFrom',{time:clock(date)}) : clock(date)
  const status=t('schedule.'+(item.status ?? (event.due>=now ? 'planned' : 'noRunRecord')))
  const description=[cadence,body].filter(Boolean).join(' · ')
  const lines = Math.max(1,Math.min(3,1 + Math.floor((nextTop-item.top-item.minHeight)/bodyLineHeight)))
  return <div className="sw-list-wrap sw-single"><article className="sw-card sw-list-face">
    <div className="sw-list-head sw-card-meta" data-plan-color={item.color || undefined} style={labelColorStyle(item.color)}>
      <time dateTime={date.toISOString()}>{time}</time><small title={status}>{status}</small>{plan && menu?.(plan)}
    </div>
    <div className="sw-list-row"><SlotMark status={item.status}/>
      <button type="button" className="sw-card-open sw-row-title" onClick={()=>open(item)} title={[title,time,cadence].filter(Boolean).join(' · ')}>{title}{series && <span className="sr-only"> · {time} · {cadence}</span>}</button>
    </div>
    {description && <p className="sw-single-body" style={{WebkitLineClamp:lines}}>{description}</p>}
    {attachment && <CardFile file={attachment}/>}
  </article></div>
}
function WeekFolder({items,open,menu,clock}:ItemActions & {items:DayEntry[]}) {
  const {t}=useTranslation(), first=items[0]!, last=items[items.length-1]!
  const range=first.top===last.top ? clock(first.date) : clock(first.date)+'–'+clock(last.date)
  const count=t('schedule.groupCount',{count:items.length})
  return <div className="sw-list-wrap sw-file" style={{maxHeight:folderHeight}}>
      <Popover>
      <PopoverTrigger className="sw-list-head sw-folder" aria-label={count+' · '+range}>
        <strong>{count}</strong><small>{range}</small>
      </PopoverTrigger>
      <div className="sw-list-rows" role="group" aria-label={count}>
        {items.map(item => <div className="sw-index-row" key={item.key}>
          <button type="button" className="sw-list-row" tabIndex={-1} onClick={()=>open(item)} title={[item.title,clock(item.date),item.status && t('schedule.'+item.status)].filter(Boolean).join(' · ')}><SlotMark status={item.status}/><span className="sw-row-title">{item.title}</span><time dateTime={item.date.toISOString()}>{clock(item.date)}</time></button>
          <button type="button" className="sw-file-tab" data-plan-color={item.color || undefined} style={tabStyle(item.color)}
            title={item.title+' · '+clock(item.date)} aria-label={item.title+' · '+clock(item.date)} onClick={()=>open(item)}>{tabTitle(item.title)}</button>
        </div>)}
      </div>
      <PopoverContent align="start" sideOffset={6} className="sw-folder-panel">
        <header><PopoverTitle className="sw-folder-time">{range}</PopoverTitle><PopoverClose aria-label={t('schedule.closeGroup')}>×</PopoverClose></header>
        <ol>{items.map(item=>(
          <li key={item.key}>
            <button type="button" className="sw-entry" onClick={()=>open(item)} aria-label={[item.title,clock(item.date),item.status && t('schedule.'+item.status)].filter(Boolean).join(' · ')}><SlotMark status={item.status}/><strong>{item.title}</strong>{item.series && <small>{t('schedule.daySlots',{count:item.series.length})}</small>}</button>
            {menu?.(item.plan)}
          </li>
        ))}</ol>
      </PopoverContent>
      </Popover>
    </div>
}

export function WeekBoard({day,choose,plans,events,query,open,openPlan,menu,focusSlot,now=new Date()}:{day:Date;choose:(d:Date)=>void;plans:Plan[];events:Occurrence[];query:string;open:(e:PlanSlot)=>void;openPlan:(p:Plan)=>void;menu?:ItemActions['menu'];focusSlot?:{id:string;due:number}|null;now?:Date}){
  const openItem=(item:WeekItem)=>item.rule?.startsWith('interval:') ? openPlan(item.plan) : open(item.event)
  const {t,i18n}=useTranslation(),scroller=useRef<HTMLDivElement>(null),start=weekStart(day),today=+localDay(now), map=new Map(plans.map(p=>[p.id,p])),filter=query.trim().toLocaleLowerCase()
  const positioned=useRef(''), lastFocused=useRef('')
  const dates=Array.from({length:7},(_,i)=>localDay(start,i)), clock=(d:Date)=>d.toLocaleTimeString(i18n.language,{hour:'2-digit',minute:'2-digit',hourCycle:'h23'})
  const days=new Map<number,Occurrence[]>()
  for(const e of events){
    const p=map.get(e.plan)
    if(!p || e.run?.manual || (e.planOnly && (!p.enabled || e.due > +now)))continue
    if(filter&&!(p.name+' '+(p.prompt??'')).toLocaleLowerCase().includes(filter))continue
    const k=+localDay(new Date(e.due));if(!days.has(k))days.set(k,[])
    const status=e.runStatus === 'failed' && e.runDetail ? runStatus({status:e.runStatus,detail:e.runDetail})
      : e.runStatus ?? (e.run ? runStatus(e.run) : e.runId ? 'statusUnavailable' : undefined)
    days.get(k)!.push({plan:e.plan,due:e.due,runId:e.runId ?? e.run?.id,...(status ? {runStatus:status} : {})})
  }
  const dayEvents=days.get(+day)??[]
  const focus=focusSlot && dayEvents.find(e=>e.plan===focusSlot.id && e.due===focusSlot.due)
  const weekGroups=dates.map(d=>groupDay((days.get(+d)??[]).map(e=>weekItem(e,map.get(e.plan)!))))
  const selectedGroups=weekGroups[dates.findIndex(d=>+d===+day)]
  const focusTop=focus && selectedGroups?.find(group=>group.items.some(item=>item.event===focus || item.series?.some(slot=>slot.event===focus)))?.top
  const viewKey=dateKey(start)+':'+filter, focusKey=focus ? focus.plan+':'+focus.due : ''
  const firstTaskDay=dates.find((_,i)=>weekGroups[i]!.length>0)
  const earliestTop=Math.min(...weekGroups.map(groups=>groups[0]?.top ?? Infinity))
  const selectedTop=selectedGroups?.[0]?.top
  useLayoutEffect(()=>{
    const root=scroller.current
    if(!root)return
    if(!Number.isFinite(earliestTop)){positioned.current='';return}
    // 一周共用一条时间轴；新建任务的定位只执行一次，切回当天不再触发。
    const newFocus=focusKey!=='' && focusKey!==lastFocused.current
    if(positioned.current===viewKey && !newFocus)return
    positioned.current=viewKey
    if(newFocus)lastFocused.current=focusKey
    const singleDay=getComputedStyle(root).getPropertyValue('--sw-single-day').trim()==='1'
    const top=newFocus && focusTop!=null ? focusTop : singleDay && selectedTop!=null ? selectedTop : earliestTop
    root.scrollTop=Math.max(0,top-Math.min(64,root.clientHeight/4))
  },[viewKey,earliestTop,selectedTop,focusKey,focusTop])
  return <div ref={scroller} className="sw-scroll" tabIndex={0} aria-label={t('schedule.weekView')}><div className="sw-head"><span/>{dates.map(d=><button key={+d} aria-pressed={+day===+d} data-today={+d===today||undefined} onClick={()=>choose(d)}>{d.toLocaleDateString(i18n.language,{weekday:'short'})}<b>{d.getDate()}</b></button>)}</div>
    {!firstTaskDay&&<p role="status" className="sw-no-events">{t(filter?'schedule.noMatch':'schedule.emptyWeek')}</p>}
    <div className="sw-board">
      <div className="sw-axis">{Array.from({length:24},(_,h)=><span key={h} style={{top:h*64}}>{String(h).padStart(2,'0')}:00</span>)}</div>
      {dates.map((d,index)=>{
        const groups=weekGroups[index]!
        return <div key={+d} className="sw-day" data-selected={+d===+day||undefined}>
          {+d===+day && !groups.length && firstTaskDay && <p className="sw-empty-day">{t('schedule.emptyDay')} <button onClick={()=>choose(firstTaskDay)}>{t('schedule.goToTaskDay')}</button></p>}
          {groups.map(({top,items},i)=><div className="sw-slot" key={items[0]!.key} style={{top}}>
            {items.length>1 ? <WeekFolder items={items} open={openItem} menu={menu} clock={clock}/> : <WeekCard item={items[0]!} now={+now} nextTop={groups[i+1]?.top ?? Infinity} open={openItem} menu={menu} clock={clock}/>}
          </div>)}
        </div>
      })}
      {today>=+start&&today<+localDay(start,7)&&<div className="sw-now" style={{top:(now.getHours()*60+now.getMinutes())*64/60}}><span>{clock(now)}</span></div>}
    </div>
  </div>
}
