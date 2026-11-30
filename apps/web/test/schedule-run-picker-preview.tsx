import { useState } from 'react'
import { createRoot } from 'react-dom/client'
import i18n from 'i18next'
import { initReactI18next } from 'react-i18next'
import { Button } from '@monkeyai/ui/components/button'
import { Popover, PopoverContent, PopoverTrigger } from '@monkeyai/ui/components/popover'
import { HugeiconsIcon } from '@hugeicons/react'
import { HierarchySquare02Icon } from '@hugeicons/core-free-icons'
import { ScheduleRunPicker } from '../src/pages/ScheduleRunPicker'
import { dateText, type Run } from '../src/features/schedules/data'
import { scheduleZh } from '../src/shared/i18n/locales/schedules'
import { useSidebarSessionGroups } from '../src/app/shell/useSidebarSessionGroups'
import '../src/app/styles.css'

await i18n.use(initReactI18next).init({lng:'zh-CN', resources:{'zh-CN':{translation:{schedule:scheduleZh}}}})
const name = '发送项目进度提醒', zone = 'Asia/Shanghai'
const runs: Run[] = [24, 23, 22].map((day, i) => ({id:String(day), plan:'example', name,
  due:Date.UTC(2026, 10, day, 10, i ? 30 : 38), started:0, session:'chat-'+day, status:i ? 'completed' : 'failed',
  manual:!i, detail:i ? '项目进度提醒已发送。' : '这次提醒未能发出。'}))

function Preview() {
  const [run, select] = useState(runs[0]!), [details, show] = useState(false)
  const sidebar = new URLSearchParams(location.search).has('sidebar')
  const { groups } = useSidebarSessionGroups(examples, [])
  return <main style={{minHeight:'100dvh',background:'var(--muted)',padding:'clamp(8px,3vw,42px)'}}>
    {sidebar && <div style={{maxWidth:1080,margin:'0 auto 18px'}}><h1 style={{fontSize:21,fontWeight:600}}>定时任务会话</h1><p style={{color:'var(--muted-foreground)',fontSize:13}}>同一任务运行三次，左侧只留最新会话。点右上角「运行记录」可查看前两次。</p></div>}
    <div style={{maxWidth:1080,margin:'auto',display:'flex',flexWrap:'wrap',gap:8}}>
    {sidebar && <aside aria-label="会话列表" style={{flex:'1 1 210px',background:'var(--sidebar)',border:'1px solid var(--border)',borderRadius:14,padding:16}}>
      <strong style={{fontSize:14}}>会话列表</strong><h2 style={{margin:'22px 0 6px',fontSize:12,color:'var(--muted-foreground)'}}>定时任务</h2>
      {groups.scheduled.map(s => <Button key={s.id} variant={run.session === s.id ? 'secondary' : 'ghost'} size="sm" onClick={()=>{select(runs.find(r=>r.session===s.id)!);show(false)}}>{s.title}</Button>)}
      <h2 style={{margin:'22px 0 6px',fontSize:12,color:'var(--muted-foreground)'}}>项目</h2><p style={{fontSize:14}}>产品周会</p>
    </aside>}
    <section className="chat-page" style={{flex:'4 1 440px',minHeight:'76dvh',minWidth:0,background:'var(--background)',border:'1px solid var(--border)',borderRadius:14,overflow:'hidden'}}>
      <header className="session-page-header" style={{display:'flex',alignItems:'center',gap:6,padding:'0 14px',height:52,borderBottom:'1px solid var(--border)'}}>
        <strong style={{flex:1,minWidth:0,overflow:'hidden',textOverflow:'ellipsis',whiteSpace:'nowrap',fontSize:14}}>{name}</strong>
        <Popover><PopoverTrigger render={<Button variant="ghost" size="sm" aria-label="子任务" className="gap-1.5 text-sm text-muted-foreground" />}>
          <HugeiconsIcon icon={HierarchySquare02Icon} size={16} /><span className="session-header-action-label">子任务</span>
        </PopoverTrigger><PopoverContent align="end">本次运行没有进行中的子任务。</PopoverContent></Popover>
        <ScheduleRunPicker runs={new URLSearchParams(location.search).has('single') ? runs.slice(0,1) : runs} selected={run.id} zone={zone} onRetry={()=>{}} onSelect={r=>{select(r);show(false)}} onDetails={()=>show(true)} />
      </header>
      <article style={{maxWidth:680,margin:'0 auto',padding:'clamp(24px,5vw,64px) 20px',fontSize:15}}>
        {details ? <><h2 style={{fontWeight:600}}>计划详情</h2><p style={{margin:'16px 0'}}>{name} · 每天 18:30</p><Button variant="outline" size="sm" onClick={()=>show(false)}>返回会话</Button></> : <>
          <p style={{textAlign:'center',color:'var(--muted-foreground)',fontSize:12}}>{dateText(run.due,'zh-CN',zone)}</p>
          <p style={{width:'fit-content',margin:'30px 0 32px auto',background:'var(--muted)',borderRadius:'16px 16px 4px 16px',padding:'10px 16px'}}>请发送今天的项目进度提醒。</p>
          <p>{run.detail}</p>
        </>}
      </article>
    </section></div>
    <p style={{margin:'12px auto',maxWidth:1080,fontSize:12,color:'var(--muted-foreground)'}}>交互预览 · 使用示例记录，不会发送消息。</p>
  </main>
}
const examples = runs.map((r,i) => ({id:r.session, title:r.name, cwd:'', status:'idle' as const, updatedAt:new Date(r.due).toISOString(), scheduledSession:true, previousScheduleSession:i>0}))
createRoot(document.getElementById('root')!).render(<Preview />)
