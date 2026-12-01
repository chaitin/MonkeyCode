import assert from 'node:assert/strict'
import {test} from 'node:test'
import {act, createElement as h} from 'react'
import {createMarkdownDom} from './helpers/markdown-dom.ts'
import {createSourceLoader, fakeTranslation} from './helpers/load-source.ts'

test('周历按当天最近的定时记录更新，未来安排和手动运行不覆盖结果', async t=>{
  const dom=createMarkdownDom(), {createRoot}=await import('react-dom/client')
  const root=createRoot(document.body.appendChild(document.createElement('div')))
  t.after(async()=>{await act(async ()=>root.unmount());dom.close()})
  const loader=createSourceLoader({'react-i18next':fakeTranslation(),'@/services/acp':{},'@/shared/FileTypeIcon':{FileTypeIcon:()=>null}})
  const {WeekBoard}=loader.load(loader.source('pages/ScheduleWeek.tsx'))
  const day=new Date(2026,10,24), at=(min:number)=>+new Date(2026,10,24,16,min)
  const slot=(min:number,runStatus?:string)=>({plan:'a',due:at(min),...(runStatus?{runId:String(min),runStatus}:{})})
  const plan={id:'a',name:'收集情报',rule:'interval:5m',enabled:true}
  const render=async(status:string,folder=false)=>act(async ()=>root.render(h(WeekBoard,{
    day,now:new Date(at(42)),query:'',open(){},choose(){},plans:folder?[plan,{...plan,id:'b',rule:'daily'}]:[plan],
    events:[slot(45),slot(40,status),slot(35,'completed'),slot(30,'failed'),slot(24*60+30),{...slot(41),run:{manual:true,status:'failed'}},...(folder?[{plan:'b',due:at(30)}]:[])],
  })))
  for(const [status,label] of [['running','running'],['failed','error'],['completed','success'],['interrupted','interrupted']]){
    await render(status)
    const card=document.querySelector('.sw-day[data-selected] .sw-card')!
    assert.equal(card.querySelector('.sw-card-meta small')?.textContent,'status.'+label)
    assert.equal(card.querySelector('.sw-slot-mark')?.getAttribute('aria-label'),'status.'+label)
    assert.equal(document.querySelector('.sw-day:not([data-selected]) .sw-card-meta small')?.textContent,'schedule.notRun')
  }
  await render('failed',true)
  assert.equal(document.querySelector('.sw-index-row .sw-slot-mark[data-status=error]')?.getAttribute('aria-label'),'status.error')
  await render('unknown')
  assert.equal(document.querySelector('.sw-day[data-selected] .sw-slot-mark')?.getAttribute('aria-label'),null,'不能用上一轮已完成冒充本次结果')
})
