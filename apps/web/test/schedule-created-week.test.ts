import {test} from 'node:test'
import assert from 'node:assert/strict'
import {act, createElement as h, useState} from 'react'
import {MemoryRouter, useLocation} from 'react-router'
import {createMarkdownDom} from './helpers/markdown-dom.ts'
import {createSourceLoader, fakeTranslation} from './helpers/load-source.ts'

const dataLoader = createSourceLoader({'@/services/acp': {}})
const scheduleData = dataLoader.load(dataLoader.source('features/schedules/data.ts'))

test('从卡片布局新建后仍留在卡片，不因运行日期切到周视图', async t => {
  const dom = createMarkdownDom(), {createRoot} = await import('react-dom/client')
  const root = createRoot(document.body.appendChild(document.createElement('div')))
  t.after(async () => {await act(async ()=>root.unmount()); dom.close()})
  const due = +new Date(2026, 11, 4, 19, 30)
  const plans = [{id:'legacy',revision:1,enabled:true,next:Date.parse('2026-11-24T09:00:00+08:00'),name:'旧计划',prompt:'',rule:'daily',zone:'Asia/Shanghai',displayZone:'Asia/Tokyo'}]
  const loader = createSourceLoader({
    'react-i18next': fakeTranslation(), 'sonner': {toast:()=>{}},
    '@hugeicons/react': {HugeiconsIcon:()=>null}, '@hugeicons/core-free-icons': {},
    '@monkeyai/ui/components/dropdown-menu': {DropdownMenu:()=>null}, '@monkeyai/ui/components/dialog':{},
    '@/services/acp': {supportsScheduleCalendar:()=>true,supportsPlanFields:()=>true,supportsCustomPlanColors:()=>false,supportsPlanAttachments:()=>false,supportsIntervalPlans:()=>true,supportsPlanTimeRanges:()=>false,supportsPlanMediaModels:()=>true},
    '@/features/sessions/store': {useSessions:(select:(s:object)=>unknown)=>select({ready:true})},
    './ScheduleEditor': {ScheduleEditor:({plan,saved}:{plan:typeof plans[number];saved:()=>void}) => plan.revision ? h('output',null,plan.name) : h('button',{onClick:()=>{plans.unshift({...plan,revision:1});saved()}},'保存测试任务')},
    '@/features/schedules/data': {
      ...scheduleData,
      blankPlan:()=>({id:'created',enabled:true,revision:0,next:due,name:'跨周提醒',prompt:'',rule:'daily'}),
      useScheduleData:()=>{
        const [,update]=useState(0)
        return {supported:true, refresh:async()=>update(v=>v+1), data:{plans:[...plans], runs:[], events:[]}}
      },
    },
  })
  const {SchedulesPage} = loader.load(loader.source('pages/SchedulesPage.tsx'))
  const {SidebarProvider} = loader.load(loader.source('../../../packages/ui/src/components/sidebar.tsx'))
  function Page(){const {search}=useLocation();return h('div',{'data-query':search},h(SchedulesPage))}
  const button = (text:string) => [...document.querySelectorAll('button')].find(b=>b.textContent===text)!
  await act(async ()=>root.render(h(MemoryRouter,{initialEntries:['/schedules']},h(SidebarProvider,{defaultOpen:false},h(Page)))))
  const pending = document.querySelector('.schedule-card footer span')!
  assert.match(pending.textContent!, /10:00/)
  assert.match(pending.getAttribute('title')!, /10:00.*Asia\/Tokyo/)
  await act(async ()=>button('schedule.newShort').click());await act(async ()=>button('保存测试任务').click())
  assert.equal(document.querySelector('[data-query]')?.getAttribute('data-query'),'')
  assert.equal(document.querySelector('.sw-board'), null)
  assert.match(document.querySelector('.schedule-grid')!.textContent!,/跨周提醒/)
})

test('从周视图新建后定位到实际下次运行，不显示旧运行时的未来占位卡', async t => {
  t.mock.timers.enable({apis:['Date'],now:new Date(2026,10,23,20)})
  const dom = createMarkdownDom(), {createRoot} = await import('react-dom/client')
  const root = createRoot(document.body.appendChild(document.createElement('div')))
  t.after(async () => {await act(async ()=>root.unmount()); dom.close()})
  const due = +new Date(2026, 11, 4, 19, 30)
  const notices:string[] = []
  const plans = [{id:'legacy',revision:1,enabled:true,next:0,name:'旧计划',prompt:'',rule:'daily'}]
  const loader = createSourceLoader({
    'react-i18next': fakeTranslation(), 'sonner': {toast:(message:string)=>notices.push(message)},
    '@hugeicons/react': {HugeiconsIcon:()=>null}, '@hugeicons/core-free-icons': {},
    '@monkeyai/ui/components/dropdown-menu': {DropdownMenu:()=>null}, '@monkeyai/ui/components/dialog':{},
    '@/services/acp': {supportsScheduleCalendar:()=>true,supportsPlanFields:()=>true,supportsCustomPlanColors:()=>false,supportsPlanAttachments:()=>false,supportsIntervalPlans:()=>true,supportsPlanTimeRanges:()=>false,supportsPlanMediaModels:()=>true},
    '@/features/sessions/store': {useSessions:(select:(s:object)=>unknown)=>select({ready:true})},
    './ScheduleEditor': {ScheduleEditor:({plan,saved}:{plan:typeof plans[number];saved:()=>void}) => plan.revision ? h('output',null,plan.name) : h('button',{onClick:()=>{plans.unshift({...plan,revision:1});saved()}},'保存测试任务')},
    '@/features/schedules/data': {
      ...scheduleData,
      blankPlan:()=>({id:'created',enabled:true,revision:0,next:due,name:'跨周提醒',prompt:'',rule:'daily'}),
      dateText:(n:number)=>new Date(n).toISOString(),
      nextRunText:(n:number)=>new Date(n).toISOString(),
      useScheduleData:(view:{kind:string;start:number;end:number})=>{
        const [,update]=useState(0)
        const events=plans.map(p=>({plan:p.id,due:p.next || due,planOnly:!p.next})).filter(e=>e.due>=view.start && e.due<view.end)
        return {supported:true, refresh:async()=>update(v=>v+1), data:{plans:view.kind==='history'?[]:[...plans], runs:[], events}}
      },
    },
  })
  const {SchedulesPage} = loader.load(loader.source('pages/SchedulesPage.tsx'))
  const {SidebarProvider} = loader.load(loader.source('../../../packages/ui/src/components/sidebar.tsx'))
  function Page(){const {search}=useLocation();return h('div',{'data-query':search},h(SchedulesPage))}
  const button = (text:string) => [...document.querySelectorAll('button')].find(b=>b.textContent===text)!
  await act(async ()=>root.render(h(MemoryRouter,{initialEntries:['/schedules?layout=week&day=2026-11-23']},h(SidebarProvider,{defaultOpen:false},h(Page)))))
  const sidebarButton = () => document.querySelector<HTMLButtonElement>('.schedule-header > button[aria-label="nav.showSidebar"]')
  assert.ok(sidebarButton())
  await act(async () => sidebarButton()!.click())
  assert.equal(sidebarButton(), null)
  await act(async ()=>button('schedule.newShort').click());await act(async ()=>button('保存测试任务').click())
  assert.equal(document.querySelector('[data-query]')?.getAttribute('data-query'),'?layout=week&day=2026-12-04')
  assert.equal(document.querySelector('.sw-day[data-selected] .sw-card-open')?.textContent,'跨周提醒')
  assert.deepEqual(notices,['schedule.createdNext time='+new Date(due).toISOString()])
  assert.equal(document.querySelectorAll('.sw-card').length,1)
  assert.doesNotMatch(document.querySelector('.sw-board')!.textContent!,/旧计划/)
})

test('11 月 23 日九点的两条历史计划仍在同一任务夹，不标为预计运行', async t=>{
  const dom=createMarkdownDom(), {createRoot}=await import('react-dom/client')
  const root=createRoot(document.body.appendChild(document.createElement('div')))
  t.after(async()=>{await act(async ()=>root.unmount());dom.close()})
  const loader=createSourceLoader({'react-i18next':fakeTranslation(),'@/features/schedules/data':{},
    '@/shared/FileTypeIcon':{FileTypeIcon:()=>null},
    '@monkeyai/ui/components/popover':{Popover:'div',PopoverClose:'button',PopoverTitle:'h3',PopoverTrigger:'button',PopoverContent:({children}:{children:React.ReactNode})=>h('div',null,children)}})
  const {WeekBoard}=loader.load(loader.source('pages/ScheduleWeek.tsx'))
  const day=new Date(2026,10,23), due=+new Date(2026,10,23,9)
  const plans=['提醒我睡觉','第二条计划'].map((name,i)=>({id:String(i),name,enabled:true,next:0}))
  const events=plans.map(p=>({plan:p.id,due,planOnly:true}))
  const opens:unknown[]=[]
  await act(async ()=>root.render(h(WeekBoard,{day,now:new Date(2026,10,23,20),plans,events,query:'',open:(e:unknown)=>opens.push(e),choose(){}})))
  const dayColumn=document.querySelector('.sw-day[data-selected]')!
  assert.match(dayColumn.querySelector('.sw-list-rows')!.getAttribute('aria-label')!,/count=2 · 09:00/)
  const entries=dayColumn.querySelectorAll<HTMLButtonElement>('.sw-index-row .sw-list-row')
  assert.deepEqual([...entries].map(e=>e.querySelector('.sw-row-title')?.textContent),plans.map(p=>p.name))
  await act(async ()=>entries[0]!.click()); assert.deepEqual(opens,[{plan:plans[0]!.id,due,runId:undefined}])
})
