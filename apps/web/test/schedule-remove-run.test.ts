/**
 * [INPUT]: 依赖计划工作台、运行记录与确认弹窗。
 * [OUTPUT]: 验证删除和人工核查只提交用户确认的轮次。
 * [POS]: 工作台运行记录操作回归。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
import assert from 'node:assert/strict'
import {test} from 'node:test'
import {act, createElement, type ReactNode} from 'react'
import {createMarkdownDom} from './helpers/markdown-dom.ts'
import {createSourceLoader, fakeTranslation} from './helpers/load-source.ts'

const dataLoader = createSourceLoader({'@/services/acp': {}})
const scheduleData = dataLoader.load(dataLoader.source('features/schedules/data.ts'))

test('周历进入对应计划详情，删记录不删安排，手动运行不占格', async t => {
  const dom = createMarkdownDom(), {createRoot} = await import('react-dom/client')
  const root = createRoot(document.body.appendChild(document.createElement('div')))
  t.after(async () => {await act(async () => root.unmount()); dom.close()})
  const at = (minute: number) => +new Date(2026, 10, 23, 18, minute)
  let runs = [14,25,30].map((min,i) => ({id:'run-'+min, plan:'old', name:'提醒我吃饭', status:i?'failed':'skipped', session:i===2?'chat-30':'', detail:i===1?'model_unavailable':'', due:at(min), removable:true}))
  const notices: unknown[][] = []
  let q = new URLSearchParams('day=2026-11-23'), planId:string|undefined
  const calls: unknown[] = [], routes:string[]=[]
  const plan = {id:'old', name:'提醒我吃饭', prompt:'',enabled:true,next:at(140),rule:'daily'}
  const scheduled = runs.map(r=>({plan:plan.id,due:r.due}))
  const wrap = ({children}: {children?:ReactNode}) => createElement('div', {}, children)
  const loader = createSourceLoader({
    '@monkeyai/ui/components/sidebar': { useSidebar: () => ({ open: true, isMobile: false }) },
    'react-router': {useNavigate:()=>(path:string)=>{routes.push(path);const url=new URL(path,'http://localhost');planId=url.pathname.split('/')[2];q=url.searchParams;render()}, useParams:()=>({planId}), useSearchParams:()=>[q,(change:(v:URLSearchParams)=>URLSearchParams)=>{q=change(q);render()}], useLocation:()=>({pathname:'/schedules',search:'?day=2026-11-23'})},
    'react-i18next':fakeTranslation(), 'sonner':{toast:(...args:unknown[])=>notices.push(args)},
    '@hugeicons/react':{HugeiconsIcon:()=>null}, '@hugeicons/core-free-icons':{},
    '@monkeyai/ui/components/dropdown-menu': {DropdownMenu:wrap, DropdownMenuContent:wrap, DropdownMenuTrigger:'button', DropdownMenuItem:'button'},
    '@monkeyai/ui/components/dialog': {Dialog:wrap, DialogContent:wrap, DialogTitle:'h2', DialogDescription:'p'},
    '@monkeyai/ui/components/popover': {Popover:wrap, PopoverTrigger:'button', PopoverContent:({children,className}:{children:ReactNode;className:string})=>createElement('div',{className},children), PopoverClose:'button', PopoverTitle:'strong'},
    './ScheduleEditor':{}, '@/services/acp':{supportsScheduleCalendar:()=>true},
    '@/features/sessions/store':{useSessions:(select:(s:object)=>unknown)=>select({ready:true})},
    '@/features/schedules/data':{
      ...scheduleData,
      useScheduleData:()=>({supported:true, data:{plans:[plan],runs,events:[...scheduled.map(e=>({...e,runId:runs.find(r=>r.due===e.due)?.id})),{plan:plan.id,due:at(140)},{plan:plan.id,due:at(0),run:{manual:true,name:'临时执行'}},{plan:'deleted',due:at(-180),archived:{name:'昨天的归档计划'}}]}, refresh:render}),
      runLink:(r:{id:string;plan:string;session:string})=>'/sessions/'+r.session+'?schedule='+r.plan+'&run='+r.id,
      runStatus:(r:{status:string})=>r.status, dateText:(n:number)=>new Date(n).getMinutes().toString(),
      nextRunText:(n:number)=>new Date(n).getMinutes().toString(),
      scheduleRequest:async (name:string,params:{id:string;run:string})=>{calls.push([name,params]);runs=runs.filter(r=>r.id!==params.run)},
    },
  })
  const {SchedulesPage} = loader.load(loader.source('pages/SchedulesPage.tsx'))
  function render(){root.render(createElement(SchedulesPage))}
  const btn = (label:string, scope:Element = document.body) => [...scope.querySelectorAll('button')].find(b=>b.textContent===label)!
  await act(async () => render())
  const rows = () => document.querySelectorAll('.sw-index-row')
  assert.equal(rows().length,3)
  assert.equal(btn('schedule.removeRun'),undefined)
  assert.doesNotMatch(document.querySelector('.sw-board')!.textContent!,/临时执行|schedule.failed/)
  assert.doesNotMatch(document.querySelector('.sw-board')!.textContent!,/昨天的归档计划/)
  await act(async ()=>rows()[1]!.querySelector<HTMLButtonElement>('.sw-list-row')!.click())
  assert.equal(routes.at(-1),'/schedules/old?due='+at(25)+'&run=run-25')
  assert.equal(document.querySelector('.sd-title')?.textContent,plan.name)
  assert.match(document.querySelector('.sd-last-run')!.textContent!,/schedule.failed/)
  assert.equal(document.querySelector('.schedule-outcome'), null)
  planId=undefined;q=new URLSearchParams('day=2026-11-23');await act(async () => render())
  assert.equal(rows().length,3)
  await act(async ()=>rows()[1]!.querySelector<HTMLButtonElement>('.sw-list-row')!.click())
  assert.equal(routes.at(-1),'/schedules/old?due='+at(25)+'&run=run-25')
  planId=undefined;q=new URLSearchParams('tab=runs');await act(async () => render())
  const history = () => document.querySelectorAll('.schedule-record-row')
  assert.equal(history().length,3)
  const before = routes.length
  await act(async ()=>history()[1]!.querySelector<HTMLButtonElement>('.schedule-record')!.click())
  assert.equal(routes.length,before)
  assert.deepEqual(notices.at(-1),['schedule.noSession',{description:'schedule.model_unavailable defaultValue=schedule.failed'}])
  await act(async ()=>history()[2]!.querySelector<HTMLButtonElement>('.schedule-record')!.click())
  assert.equal(routes.at(-1),'/sessions/chat-30?schedule=old&run=run-30')
  planId=undefined;q=new URLSearchParams('tab=runs');await act(async () => render())
  const removeButton = (row: Element) => row.querySelector<HTMLButtonElement>('[title="schedule.removeRun"]')
  await act(async ()=>removeButton(history()[1]!)!.click())
  assert.match(document.querySelector('.schedule-confirm')?.parentElement?.textContent??'', /time=25/)
  await act(async ()=>btn('schedule.cancel').click())
  assert.deepEqual(calls,[])
  await act(async ()=>removeButton(history()[1]!)!.click())
  await act(async ()=>btn('schedule.removeRun',document.querySelector('.schedule-confirm')!).click())
  assert.deepEqual(calls,[['removeRun',{id:'old',run:'run-25'}]])
  assert.equal(history().length,2)
  runs[0]!.status='unknown'; runs[0]!.removable=false; await act(async () => render())
  assert.equal(removeButton(history()[0]!),null)
  await act(async()=>btn('schedule.reviewRun',history()[0]!).click())
  assert.equal(calls.length,1)
  await act(async()=>btn('schedule.cancel').click())
  assert.equal(calls.length,1)
  await act(async()=>btn('schedule.reviewRun',history()[0]!).click())
  await act(async()=>btn('schedule.reviewRun',document.querySelector('.schedule-confirm')!).click())
  assert.deepEqual(calls.at(-1),['review',{id:'run-14'}])
  runs=[]; q=new URLSearchParams('tab=runs&plan=deleted-id'); await act(async () => render())
  assert.equal(document.querySelector('[data-filter="plan"]')?.textContent,'schedule.missingPlan')
  await act(async () => btn('schedule.resetFilters').click())
  assert.equal(q.has('plan'),false)
})
