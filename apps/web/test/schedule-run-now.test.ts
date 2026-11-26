import { test } from 'node:test'
import assert from 'node:assert/strict'
import { act, createElement, type ReactNode } from 'react'
import { createMarkdownDom } from './helpers/markdown-dom.ts'
import { createSourceLoader, fakeTranslation } from './helpers/load-source.ts'

test('立即运行只打开本次对话，启动失败或主动离开时不跳转', async t => {
  const dom = createMarkdownDom(), { createRoot } = await import('react-dom/client')
  const root = createRoot(document.body.appendChild(document.createElement('div')))
  t.after(async () => { await act(async () => root.unmount()); dom.close() })
  const run = { id: 'run', plan: 'plan', name: '提醒我下班', due: 1, started: 1, status: 'running', session: '', manual: true }
  const plan = { id: 'plan', name: run.name, prompt: run.name }
  const selectedPlan = plan.id, history = [{...run,status:'unknown'}]
  const routes: string[] = [], notifications: string[] = [], requests: string[] = []
  let finish!: (value: object) => void, locationKey = 'detail'
  const rows = [{...run,id:'queued',session:'queued-chat'}]
  const acp = { supportsScheduleCalendar: () => true, supportsPlanFields: () => true }
  const dataLoader = createSourceLoader({ '@/services/acp': acp })
  const data = dataLoader.load(dataLoader.source('features/schedules/data.ts'))
  const loader = createSourceLoader({
    '@monkeyai/ui/components/sidebar': { useSidebar: () => ({ open: true, isMobile: false }) },
    'react-router': { useNavigate: () => (url: string) => routes.push(url), useParams: () => ({planId:selectedPlan}), useSearchParams: () => [new URLSearchParams('run=run')], useLocation: () => ({key:locationKey}) },
    'react-i18next': fakeTranslation(), 'sonner': { toast: (s: string) => notifications.push(s) },
    '@hugeicons/react': { HugeiconsIcon: () => null }, '@hugeicons/core-free-icons': {},
    '@monkeyai/ui/components/dropdown-menu': { DropdownMenu: () => null },
    '@monkeyai/ui/components/dialog': { Dialog: ({children}: {children?: ReactNode}) => createElement('div', {}, children), DialogContent: ({children}: {children?: ReactNode}) => createElement('div', {className:'schedule-detail-dialog'}, children), DialogTitle: 'h1' },
    './ScheduleEditor': {}, '@/services/acp': acp,
    '@/features/sessions/store': { useSessions: (select: (s: object) => unknown) => select({ sessions: [], ready: true, notificationScope: {accountId:'a',serverUrl:'s'} }) },
    '@/features/schedules/data': { ...data, useScheduleData: () => ({ data: {plans:[plan,{...plan,id:'other'}],runs:history}, supported:true, refresh: async () => {} }), scheduleRequest: (name: string, params: Record<string,string>) => {
      if (name === 'runs') return Promise.resolve(rows)
      assert.equal(name, 'run')
      requests.push(params.requestId!)
      return new Promise<object>(resolve => { finish = resolve })
    } },
  })
  const { SchedulesPage } = loader.load(loader.source('pages/SchedulesPage.tsx'))
  const render = () => act(async () => root.render(createElement(SchedulesPage)))
  await render()
  const button = () => document.querySelector<HTMLButtonElement>('.schedule-detail-dialog .schedule-create')!
  const click = async () => {
    assert.equal(button().textContent, 'schedule.run')
    assert.equal(button().disabled, false)
    await act(async () => button().click())
    assert.equal(document.querySelector('.schedule-confirm'), null)
  }
  await click()
  const first = finish
  await click()
  await act(async () => finish({...run, session:'second'}))
  await act(async () => first({...run, session:'first'}))
  assert.deepEqual(routes, ['/sessions/second?schedule=plan&run=run'])
  assert.equal(new Set(requests).size, 2)
  await click()
  await act(async () => finish({...run,id:'queued',status:'queued'}))
  assert.equal(button().textContent, 'schedule.run')
  assert.equal(button().disabled, false)
  await act(async () => { await new Promise(resolve => setTimeout(resolve, 600)) })
  assert.equal(routes.at(-1), '/sessions/queued-chat?schedule=plan&run=queued')
  await click()
  locationKey = 'elsewhere'
  await render()
  await act(async () => finish({...run,session:'late'}))
  assert.equal(routes.length, 2)
})

test('运行通知直接打开已有聊天，没有聊天的通知不提供打开入口', async t => {
  const dom = createMarkdownDom(), {createRoot} = await import('react-dom/client')
  const root = createRoot(document.body.appendChild(document.createElement('div')))
  t.after(async()=>{await act(async ()=>root.unmount()); dom.close()})
  const routes:string[] = [], actions:(()=>void)[] = []
  type Notice = {id:string;plan?:string;name:string;status:string;session?:string;body?:string}
  const native: {id:string;sessionId:string;body:string}[] = [], bodies:(string|undefined)[] = []
  let emit!: (n:Notice)=>void
  let account: {id:string; server:{url:string}} | null = {id:'a', server:{url:'s'}}
  const abnormal = (_title:string, opts:{action?:{onClick:()=>void}}) => { if (opts.action) actions.push(opts.action.onClick) }
  const acp = {onScheduleFinished:(fn:typeof emit)=>{emit=fn;return ()=>{}}}
  const loader = createSourceLoader({
    'react-router':{useNavigate:()=> (url:string)=>routes.push(url)}, 'react-i18next':fakeTranslation(),
    '@/entities/account/store':{useAuth:{getState:()=>({account})}},
    'sonner':{toast:Object.assign(abnormal,{error:abnormal,success:(title:string, opts:{description?:string;className:string;action?:{onClick:()=>void}})=>{
      assert.equal(title,'notifications.success'); assert.equal(opts.className,'session-toast')
      bodies.push(opts.description); if (opts.action) actions.push(opts.action.onClick)
    }})},
    '@/services/host':{host:{showSessionNotification:async (n:typeof native[number])=>{native.push(n);return true}}},
    '@/services/acp':acp,'./ScheduleEditor':{},'./ScheduleWeek':{},'./ScheduleRunActions':{},'@/features/sessions/store':{useSessions:{getState:()=>({notificationScope:{accountId:'a',serverUrl:'s'}})}},
    '@hugeicons/react':{},'@hugeicons/core-free-icons':{},'@monkeyai/ui/components/dropdown-menu':{},'@monkeyai/ui/components/dialog':{},
  })
  const {ScheduleNotifications} = loader.load(loader.source('pages/SchedulesPage.tsx'))
  await act(async ()=>root.render(createElement(ScheduleNotifications)))
  const common = {name:'每日提醒',status:'completed'}
  for (const status of ['missed', 'skipped', 'cancelled']) {
    emit({...common, id:status, status, session:'chat'})
  }
  assert.equal(native.length, 0, '未运行不发系统通知')
  assert.equal(actions.length, 0, '未运行不弹应用内提醒')
  emit({...common,id:'first',plan:'plan-a',session:'chat',body:'该看盘了'}); emit({...common,id:'second',plan:'plan-a'}); emit({...common,id:'third',plan:'plan-b'}); emit({...common,id:'legacy'})
  assert.deepEqual(bodies,Array(4).fill(common.name)); assert.deepEqual(native.map(n=>[n.id,n.sessionId,n.body]),[['first','chat',common.name]])
  assert.deepEqual(routes, [])
  assert.equal(actions.length, 1)
  actions[0]!()
  assert.deepEqual(routes,['/sessions/chat'])
  emit({...common,id:'failed',status:'failed',session:'failed-chat'})
  emit({...common,id:'interrupted',status:'interrupted',session:'stopped-chat'})
  emit({...common,id:'before-chat',status:'failed'})
  assert.equal(actions.length,3)
  for (const open of actions.slice(1)) open()
  assert.deepEqual(routes.slice(1),['/sessions/failed-chat','/sessions/stopped-chat'])
  for (const changed of [{id:'b',server:{url:'s'}}, {id:'a',server:{url:'other'}}, null]) {
    account = changed
    actions[0]!()
    assert.equal(routes.length,3,'切换账号、服务器或退出登录后旧通知不能打开聊天')
  }
})
