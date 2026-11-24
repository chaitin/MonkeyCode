import assert from 'node:assert/strict'
import {test} from 'node:test'
import {act, createElement, type ReactNode} from 'react'
import {createMarkdownDom} from './helpers/markdown-dom.ts'
import {createSourceLoader, fakeTranslation} from './helpers/load-source.ts'

test('周历进入对应计划详情，删记录不删安排，手动运行不占格', async t => {
  const dom = createMarkdownDom(), {createRoot} = await import('react-dom/client')
  const root = createRoot(document.body.appendChild(document.createElement('div')))
  t.after(async () => {await act(() => root.unmount()); dom.close()})
  const at = (minute: number) => +new Date(2026, 10, 23, 18, minute)
  let runs = [14,25,30].map((min,i) => ({id:'run-'+min, plan:'old', name:'提醒我吃饭', status:i?'failed':'skipped', due:at(min), removable:true}))
  let q = new URLSearchParams('day=2026-11-23'), planId:string|undefined
  const calls: unknown[] = [], routes:string[]=[]
  const plan = {id:'old', name:'提醒我吃饭', prompt:'',enabled:true,next:at(140),rule:'daily'}
  const scheduled = runs.map(r=>({plan:plan.id,due:r.due}))
  const wrap = ({children}: {children?:ReactNode}) => createElement('div', {}, children)
  const loader = createSourceLoader({
    '@monkeyai/ui/components/sidebar': { useSidebar: () => ({ open: true, isMobile: false }) },
    'react-router': {useNavigate:()=>(path:string)=>{routes.push(path);const url=new URL(path,'http://localhost');planId=url.pathname.split('/')[2];q=url.searchParams;render()}, useParams:()=>({planId}), useSearchParams:()=>[q,(change:(v:URLSearchParams)=>URLSearchParams)=>{q=change(q);render()}], useLocation:()=>({pathname:'/schedules',search:'?day=2026-11-23'})},
    'react-i18next':fakeTranslation(), 'sonner':{toast:()=>{}},
    '@hugeicons/react':{HugeiconsIcon:()=>null}, '@hugeicons/core-free-icons':{},
    '@monkeyai/ui/components/dropdown-menu': {DropdownMenu:wrap, DropdownMenuContent:wrap, DropdownMenuTrigger:'button', DropdownMenuItem:'button'},
    '@monkeyai/ui/components/dialog': {Dialog:wrap, DialogContent:wrap, DialogTitle:'h2', DialogDescription:'p'},
    '@monkeyai/ui/components/popover': {Popover:wrap, PopoverTrigger:'button', PopoverContent:({children,className}:{children:ReactNode;className:string})=>createElement('div',{className},children), PopoverClose:'button', PopoverTitle:'strong'},
    './ScheduleEditor':{ruleText:()=>''}, '@/services/acp':{supportsScheduleCalendar:()=>true},
    '@/features/sessions/store':{useSessions:(select:(s:object)=>unknown)=>select({ready:true})},
    '@/features/schedules/data':{
      useScheduleData:()=>({supported:true, data:{plans:[plan],runs,events:[...scheduled.map(e=>({...e,runId:runs.find(r=>r.due===e.due)?.id})),{plan:plan.id,due:at(140)},{plan:plan.id,due:at(0),run:{manual:true,name:'临时执行'}},{plan:'deleted',due:at(-180),archived:{name:'昨天的归档计划'}}]}, refresh:render}),
      runDetailLink:(r:{id:string;plan:string})=>'/schedules/'+r.plan+'?run='+r.id,
      runStatus:(r:{status:string})=>r.status, dateText:(n:number)=>new Date(n).getMinutes().toString(),
      scheduleRequest:async (name:string,params:{id:string;run:string})=>{calls.push([name,params]);runs=runs.filter(r=>r.id!==params.run)},
    },
  })
  const {SchedulesPage} = loader.load(loader.source('pages/SchedulesPage.tsx'))
  function render(){root.render(createElement(SchedulesPage))}
  const btn = (label:string, scope:Element = document.body) => [...scope.querySelectorAll('button')].find(b=>b.textContent===label)!
  await act(render)
  const rows = () => document.querySelectorAll('.sw-folder-panel li')
  assert.equal(rows().length,3)
  assert.equal(btn('schedule.removeRun'),undefined)
  assert.doesNotMatch(document.querySelector('.sw-board')!.textContent!,/临时执行|schedule.failed/)
  assert.doesNotMatch(document.querySelector('.sw-board')!.textContent!,/昨天的归档计划/)
  await act(()=>rows()[1]!.querySelector<HTMLButtonElement>('.sw-entry')!.click())
  assert.equal(routes.at(-1),'/schedules/old?due='+at(25)+'&run=run-25')
  assert.equal(document.querySelector('.sd-heading h1')?.textContent,plan.name)
  assert.match(document.querySelector('.schedule-outcome')!.textContent!,/schedule.failed/)
  const history = () => document.querySelectorAll('.schedule-record-row')
  await act(()=>btn('schedule.removeRun',history()[1]!).click())
  assert.match(document.querySelector('.schedule-confirm')?.parentElement?.textContent??'', /time=25/)
  await act(()=>btn('schedule.cancel').click())
  assert.deepEqual(calls,[])
  await act(()=>btn('schedule.removeRun',history()[1]!).click())
  const confirm = () => btn('schedule.removeRun',document.querySelector('.schedule-confirm')!)
  await act(async ()=>{confirm().click()})
  assert.deepEqual(calls,[['removeRun',{id:'old',run:'run-25'}]])
  assert.equal(history().length,2)
  assert.match(document.querySelector('.sd-history')!.textContent!, /schedule.pendingOccurrence/)
  runs[0]!.removable=false; await act(render)
  assert.equal(btn('schedule.removeRun',history()[0]!),undefined)
  planId=undefined;q=new URLSearchParams('day=2026-11-23');await act(render)
  assert.equal(rows().length,3)
  await act(()=>rows()[1]!.querySelector<HTMLButtonElement>('.sw-entry')!.click())
  assert.equal(routes.at(-1),'/schedules/old?due='+at(25))
  planId=undefined;q=new URLSearchParams('tab=runs');await act(render)
  assert.equal(history().length,2);assert.equal(btn('schedule.removeRun'),undefined)
})
