import assert from 'node:assert/strict'
import {test} from 'node:test'
import {act, createElement, type ReactNode} from 'react'
import {createMarkdownDom} from './helpers/markdown-dom.ts'
import {createSourceLoader, fakeTranslation} from './helpers/load-source.ts'

test('周历分组和历史列表都按单次记录删除，同名记录互不影响', async t => {
  const dom = createMarkdownDom(), {createRoot} = await import('react-dom/client')
  const root = createRoot(document.body.appendChild(document.createElement('div')))
  t.after(async () => {await act(() => root.unmount()); dom.close()})
  const at = (minute: number) => +new Date(2026, 10, 23, 18, minute)
  let runs = [14,25,30].map((min,i) => ({id:'run-'+min, plan:'old', name:'提醒我吃饭', status:i?'failed':'skipped', due:at(min), removable:true}))
  const q = new URLSearchParams('day=2026-11-23'), calls: unknown[] = []
  const plan = {id:'upcoming', name:'下次提醒', prompt:''}
  const wrap = ({children}: {children?:ReactNode}) => createElement('div', {}, children)
  const loader = createSourceLoader({
    '@monkeyai/ui/components/sidebar': { useSidebar: () => ({ open: true, isMobile: false }) },
    'react-router': {useNavigate:()=>()=>assert.fail('不应打开聊天或计划'), useParams:()=>({}), useSearchParams:()=>[q], useLocation:()=>({pathname:'/schedules',search:''})},
    'react-i18next':fakeTranslation(), 'sonner':{toast:()=>{}},
    '@hugeicons/react':{HugeiconsIcon:()=>null}, '@hugeicons/core-free-icons':{},
    '@monkeyai/ui/components/dropdown-menu': {DropdownMenu:wrap, DropdownMenuContent:wrap, DropdownMenuTrigger:'button', DropdownMenuItem:'button'},
    '@monkeyai/ui/components/dialog': {Dialog:wrap, DialogContent:wrap, DialogTitle:'h2', DialogDescription:'p'},
    '@monkeyai/ui/components/popover': {Popover:wrap, PopoverTrigger:'button', PopoverContent:({children,className}:{children:ReactNode;className:string})=>createElement('div',{className},children), PopoverClose:'button', PopoverTitle:'strong'},
    './ScheduleEditor':{}, '@/services/acp':{supportsScheduleCalendar:()=>true},
    '@/features/sessions/store':{useSessions:(select:(s:object)=>unknown)=>select({ready:true})},
    '@/features/schedules/data':{
      useScheduleData:()=>({supported:true, data:{plans:[plan],runs,events:[...runs.map(run=>({plan:run.plan,due:run.due,run})),{plan:plan.id,due:at(140)}]}, refresh:render}),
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
  assert.equal(btn('schedule.removeRun', document.querySelector('.sw-card')!),undefined)
  await act(()=>btn('schedule.removeRun',rows()[1]!).click())
  assert.match(document.querySelector('p')?.textContent??'', /time=25/)
  await act(()=>btn('schedule.cancel').click())
  assert.deepEqual(calls,[])
  await act(()=>btn('schedule.removeRun',rows()[1]!).click())
  const confirm = () => btn('schedule.removeRun',document.querySelector('.schedule-confirm')!)
  await act(async ()=>{confirm().click()})
  assert.deepEqual(calls,[['removeRun',{id:'old',run:'run-25'}]])
  assert.deepEqual([...rows()].map(row=>row.querySelector('.sw-entry')?.getAttribute('aria-label')),['提醒我吃饭 · 18:14','提醒我吃饭 · 18:30'])
  q.set('tab','runs'); await act(render)
  const history = () => document.querySelectorAll('.schedule-record-row')
  await act(()=>btn('schedule.removeRun',history()[1]!).click());await act(async ()=>{confirm().click()})
  assert.deepEqual(calls.at(-1),['removeRun',{id:'old',run:'run-30'}]);assert.equal(history().length,1)
  runs[0]!.removable=false; await act(render)
  assert.equal(btn('schedule.removeRun',history()[0]!),undefined)
})
