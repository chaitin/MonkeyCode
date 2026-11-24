import { useState } from 'react'
import { createRoot } from 'react-dom/client'
import i18n from 'i18next'
import { initReactI18next } from 'react-i18next'
import { WeekBoard, localDay } from '../src/pages/ScheduleWeek'
import type { Plan, Occurrence } from '../src/features/schedules/data'
import { scheduleZh } from '../src/shared/i18n/locales/schedules'
import '@monkeyai/ui/styles.css'
import '../src/pages/schedules.css'
import './schedule-folder-preview.css'

await i18n.use(initReactI18next).init({lng:'zh-CN',resources:{'zh-CN':{translation:{schedule:scheduleZh}}}})
const now = new Date(2026,10,24,18,22)
const examples = [
  [23,18,14,'提醒我下班','收好今天的工作文件，准备下班。'],
  [23,18,30,'提醒我吃饭','到晚饭时间了，先去吃饭吧。'],
  [23,20,0,'晚间阅读','留二十分钟，读完今天的一章。'],
  [24,18,14,'整理周报素材','把今天的笔记归到项目文件夹。','blue'],
  [24,18,20,'备份项目文件','备份今天更新的文件。'],
  [24,18,30,'核对明日安排','看一眼明天的日历。','#554079'],
  [24,20,0,'晚间阅读','留二十分钟，读完今天的一章。','mint'],
] as const
const plans:Plan[]=examples.map(([day,h,m,name,prompt,color],i)=>({id:'demo-'+i,revision:1,enabled:true,next:+new Date(2026,10,day,h,m),name,prompt,color,rule:'daily',clock:'',zone:'',project:'',newChat:true,model:'',effort:'default',notice:'none'}))
const receipts:Record<number,'completed'|'failed'>={0:'failed',2:'completed',3:'completed',4:'failed'}
const events:Occurrence[]=plans.map((p,i)=>({plan:p.id,due:p.next,...(receipts[i]?{prompt:p.prompt,run:{id:'sample-run-'+i,plan:p.id,name:p.name,color:p.color,due:p.next,started:p.next,status:receipts[i]!,session:'',detail:'',manual:false}}:{})}))

function Preview(){
  const [day,choose]=useState(localDay(now)), [selected,select]=useState<Occurrence|null>(null)
  const plan=plans.find(p=>p.id===selected?.plan)
  return <main className="folder-demo"><header className="demo-heading"><p>定时任务 <span>/</span> 周历</p><h1>任务清单</h1><small>点右侧彩签打开对应任务，点清单查看整组。</small></header>
    {selected&&plan ? <section className="demo-detail"><button onClick={()=>select(null)}>‹ 返回周历</button><small>{new Date(selected.due).toLocaleTimeString('zh-CN',{hour:'2-digit',minute:'2-digit'})} · {events.find(e=>e.run?.id && e.run.id===selected.runId)?.run?.status==='completed'?'已完成':selected.runId?'失败':'暂无运行记录'}</small><h2>{plan.name}</h2><p>{plan.prompt}</p></section> :
      <section className="schedule-page sw-page"><WeekBoard day={day} choose={choose} now={now} plans={plans} events={events} open={select} query=""/></section>}
    <footer>示例：周二的「整理周报」选了蓝色，「核对明日」选了紫色，「备份项目」未选色。</footer>
  </main>
}
createRoot(document.getElementById('root')!).render(<Preview/>)
