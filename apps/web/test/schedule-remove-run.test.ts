/**
 * [INPUT]: 依赖计划工作台、运行记录与确认弹窗。
 * [OUTPUT]: 验证跨日记录的列表、读屏与确认时区，核查只提交原轮次，远程任务删除固定设备和修订。
 * [POS]: 工作台运行记录操作回归。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
import assert from 'node:assert/strict'
import {test} from 'node:test'
import {act, createElement, type ReactNode} from 'react'
import {createMarkdownDom} from './helpers/markdown-dom.ts'
import {createSourceLoader, fakeTranslation, initTestI18n} from './helpers/load-source.ts'

const dataLoader = createSourceLoader({'@/services/acp': {}})
const scheduleData = dataLoader.load(dataLoader.source('features/schedules/data.ts'))

test('同一轮运行在两个时区分属两天，切换语言后仍按打开弹窗时的时区核查', async t => {
  const previousZone = process.env.TZ
  process.env.TZ = 'America/Los_Angeles'
  t.after(() => { if (previousZone === undefined) delete process.env.TZ; else process.env.TZ = previousZone })
  const dom = createMarkdownDom(), { createRoot } = await import('react-dom/client')
  const root = createRoot(document.body.appendChild(document.createElement('div')))
  t.after(async () => { await act(async () => root.unmount()); dom.close() })
  const languages = ['en-US','ja-JP','ar','zh-CN','zh-TW','ko-KR','es-419','fr-FR','de-DE','ru-RU']
  const i18n = await initTestI18n(...languages)
  const plan = { id:'tokyo', name:'東京 · القاهرة', zone:'Asia/Tokyo' }
  const due = Date.UTC(2026, 0, 2, 7, 30)
  const run = { id:'january-run', plan:plan.id, name:plan.name, due, status:'unknown', removable:false, sessionStatusUnavailable:true }
  let reads = 0
  const q = new URLSearchParams('tab=runs')
  const writes: unknown[] = []
  const wrapper = ({children}: {children?:ReactNode}) => createElement('div', {}, children)
  const loader = createSourceLoader({
    '@monkeyai/ui/components/sidebar': {useSidebar:()=>({open:true})},
    'react-router': {useParams:()=>({}), useSearchParams:()=>[q], useLocation:()=>({search:'?'+q}), useNavigate:()=>()=>{}},
    '@hugeicons/react': {HugeiconsIcon:()=>null}, '@hugeicons/core-free-icons': {},
    '@monkeyai/ui/components/dialog': {Dialog:wrapper,DialogContent:wrapper,DialogTitle:'h2',DialogDescription:'p'},
    './ScheduleEditor': {},
    '@/features/sessions/store': {useSessions:(select:(v:object)=>unknown)=>select({ready:true})},
    '@/services/host': {host:{},windowTarget:()=>null}, '@/services/acp': {supportsScheduleCalendar:()=>true},
    '@/features/schedules/data': {...scheduleData,
      useScheduleData:()=>({supported:true, data:{plans:q.has('plan') ? [plan] : [], runs:[run]}, refresh:async()=>{reads++}}),
      scheduleRequest:async (method:string, params:unknown)=>{writes.push([method,params])}},
  })
  const {SchedulesPage} = loader.load(loader.source('pages/SchedulesPage.tsx'))
  const render = () => act(async () => root.render(createElement(SchedulesPage)))
  const action = (key:string) => [...document.querySelectorAll<HTMLButtonElement>('.schedule-record-row .schedule-create')].find(b=>b.textContent===i18n.t(key)) ?? null
  const review = () => action('schedule.reviewRun')!
  const time = (lang: string, timeZone: string) => new Intl.DateTimeFormat(lang, {
    timeZone, month:'short', day:'numeric', hour:'numeric', minute:'2-digit', timeZoneName:'short',
  }).format(due)
  const row = () => document.querySelector('time')!
  const dialog = () => document.querySelector('.schedule-confirm')!.parentElement!
  await render()
  assert.ok(document.querySelector('.schedule-record-row')!.textContent!.includes(i18n.t('schedule.unreadableTurn')))
  await act(async () => action('schedule.refresh')!.click())
  assert.equal(reads,1); assert.deepEqual(writes,[],'重读不运行也不确认停止')
  assert.equal(row().dateTime, '2026-01-02T07:30:00.000Z')
  assert.match(row().textContent!, /Jan 1.*11:30.*PM.*PST/)
  assert.ok(review().getAttribute('aria-label')!.includes(row().textContent!))
  q.set('plan', plan.id)
  await render()
  assert.match(row().textContent!, /Jan 2.*4:30.*PM/)
  assert.ok(review().getAttribute('aria-label')!.includes(row().textContent!))
  await act(async () => review().click())
  q.delete('plan')
  await render()
  for (const lang of languages) {
    await act(async () => { await i18n.changeLanguage(lang) })
    assert.equal(row().textContent, time(lang, 'America/Los_Angeles'), lang)
    assert.ok(dialog().querySelector('p')!.textContent!.includes(time(lang, 'Asia/Tokyo')), lang)
    assert.ok(dialog().querySelector('p')!.textContent!.includes(plan.name))
  }
  assert.deepEqual(writes, [])
  await act(async () => dialog().querySelector<HTMLButtonElement>('button:last-child')!.click())
  assert.deepEqual(writes, [['review',{id:run.id}]])
  run.status = 'interrupted'; run.removable = true
  run.sessionStatusUnavailable = false
  await act(async () => { await i18n.changeLanguage('zh-CN') })
  await render()
  assert.equal(document.querySelector('.schedule-record [data-status="interrupted"]')?.textContent, '已中断')
  assert.equal(review(), null, '会话已中断不应要求再确认停止')
})

test('远程删除确认随十语更新，保留目标设备、任务名称和打开时的修订', async t => {
  const dom = createMarkdownDom(), {createRoot} = await import('react-dom/client')
  const languages = ['de-DE','zh-CN','en-US','zh-TW','ja-JP','ko-KR','es-419','fr-FR','ru-RU','ar']
  const i18n = await initTestI18n(...languages)
  const root = createRoot(document.body.appendChild(document.createElement('div')))
  t.after(async () => { await act(async () => root.unmount()); dom.close() })
  const target = {transport:'relay', name:'Studio — القاهرة', machineId:'studio-07'}
  const plan = {id:'p1',name:'週報 / الإثنين',prompt:'weekly notes',revision:7,enabled:true,next:Date.now()+3_600_000,rule:'weekdays'}
  const calls: unknown[] = []
  const wrap = ({children}: {children?:ReactNode}) => createElement('div',{},children)
  const loader = createSourceLoader({
    '@monkeyai/ui/components/sidebar': {useSidebar:()=>({open:true})},
    '@hugeicons/react': {HugeiconsIcon:()=>null}, '@hugeicons/core-free-icons': {},
    '@monkeyai/ui/components/dropdown-menu': {DropdownMenu:wrap,DropdownMenuTrigger:'button',DropdownMenuContent:wrap,DropdownMenuItem:'button'},
    '@monkeyai/ui/components/dialog': {Dialog:wrap,DialogContent:wrap,DialogTitle:'h2',DialogDescription:'p'},
    'react-router': {useLocation:()=>({key:'detail'}),useNavigate:()=>()=>{},useParams:()=>({planId:plan.id}),useSearchParams:()=>[new URLSearchParams()]},
    './ScheduleEditor': {}, './ScheduleDetail': {ScheduleDetail:({controls}:{controls:ReactNode})=>controls},
    '@/features/sessions/store': {useSessions:(select:(v:object)=>unknown)=>select({ready:true})},
    '@/services/host': {host:{},windowTarget:()=>target},
    '@/services/acp': {supportsScheduleCalendar:()=>true},
    '@/features/schedules/data': {...scheduleData,useScheduleData:()=>({supported:true,data:{plans:[plan],runs:[]},refresh:async()=>{}}),
      scheduleRequest:async (method:string,params:unknown)=>{calls.push([method,params])}},
  })
  const {SchedulesPage} = loader.load(loader.source('pages/SchedulesPage.tsx'))
  await act(async () => root.render(createElement(SchedulesPage)))
  const ask = () => act(async () => document.querySelector<HTMLButtonElement>('.schedule-menu-danger')!.click())
  await ask()
  plan.revision = 8
  for (const language of languages) {
    await act(async () => { await i18n.changeLanguage(language) })
    const confirmation = document.querySelector('.schedule-confirm')?.parentElement
    assert.equal(confirmation?.querySelector('bdi')?.textContent, target.name)
    assert.ok(confirmation?.textContent?.includes(plan.name),language)
    assert.ok(confirmation?.textContent?.includes(i18n.t('settings.devices.executionDevice')),language)
    assert.ok(confirmation?.textContent?.includes(i18n.t('schedule.confirmDelete',{name:'\u2068'+plan.name+'\u2069'})),language)
    assert.deepEqual(calls,[])
  }
  await act(async () => document.querySelector<HTMLButtonElement>('.schedule-confirm button:last-child')!.click())
  assert.deepEqual(calls,[['remove',{id:'p1',revision:7}]])
  target.name = '  '
  await ask()
  assert.equal(document.querySelector('.schedule-confirm')?.parentElement?.querySelector('bdi')?.textContent,target.machineId)
  await act(async () => document.querySelector<HTMLButtonElement>('.schedule-confirm button')!.click())
  assert.equal(calls.length,1)
})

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
  assert.match(document.querySelector('.sd-last-run')!.textContent!,/status.error/)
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
  assert.deepEqual(notices.at(-1),['schedule.noSession',{description:'schedule.model_unavailable defaultValue=schedule.noSession'}])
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
