/**
 * [INPUT]: 依赖工作台、十语离线词表、手动回执及设备通知替身。
 * [OUTPUT]: 验证切换语言时的进度、按原请求重试、运行跳转及侧栏刷新。
 * [POS]: 运行记录与普通会话入口的交互回归。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { act, createElement, type ReactNode } from 'react'
import { createMarkdownDom } from './helpers/markdown-dom.ts'
import { createSourceLoader, fakeTranslation, initTestI18n } from './helpers/load-source.ts'

test('立即运行只打开本次对话，启动失败或主动离开时不跳转', async t => {
  const dom = createMarkdownDom(), { createRoot } = await import('react-dom/client')
  const root = createRoot(document.body.appendChild(document.createElement('div')))
  const noticeArea = document.body.appendChild(document.createElement('aside'))
  const noticeRoot = createRoot(noticeArea)
  t.after(async () => { await act(async () => { root.unmount(); noticeRoot.unmount() }); dom.close() })
  const languages = ['ja-JP','zh-CN','en-US','zh-TW','ko-KR','es-419','fr-FR','de-DE','ru-RU','ar']
  const i18n = await initTestI18n(...languages)
  const run = { id: 'run', plan: 'plan', name: '提醒我下班', due: 1, started: 1, status: 'running', session: '', manual: true }
  const plan = { id: 'plan', name: run.name, prompt: run.name }
  const selectedPlan = plan.id, history = [{...run,status:'unknown'}]
  const routes: string[] = [], requests: string[] = []
  let finish!: (value: object) => void, fail!: (err:Error) => void, locationKey = 'detail'
  const lookups: string[] = []
  let offline = false
  const rows = [{...run,id:'queued',session:'queued-chat'}]
  type Ready = (n: {id:string; plan:string; session:string}) => void
  const listeners = new Set<Ready>(), hints = new Map<string,ReactNode>()
  let notice: ReactNode
  function renderNotices() {
    noticeRoot.render(createElement('div', {}, createElement('output', {}, notice),
      ...Array.from(hints, ([key, title]) => createElement('p', {key}, title))))
  }
  const acp = { supportsScheduleCalendar: () => true, supportsPlanFields: () => true,
    onScheduleSessionReady: (fn: Ready) => { listeners.add(fn); return () => listeners.delete(fn) } }
  const dataLoader = createSourceLoader({ '@/services/acp': acp })
  const data = dataLoader.load(dataLoader.source('features/schedules/data.ts'))
  const loader = createSourceLoader({
    '@monkeyai/ui/components/sidebar': { useSidebar: () => ({ open: true, isMobile: false }) },
    'react-router': { useNavigate: () => (url: string) => routes.push(url), useParams: () => ({planId:selectedPlan}), useSearchParams: () => [new URLSearchParams('run=run')], useLocation: () => ({key:locationKey}) },
    'sonner': { toast: Object.assign((s: ReactNode) => { notice = s; renderNotices() }, {
      loading: (s:ReactNode, opts:{id?:string}) => { const id=opts.id ?? crypto.randomUUID(); hints.set(id,s); renderNotices(); return id },
      dismiss: (id:string) => { hints.delete(id); renderNotices() },
    }) },
    '@hugeicons/react': { HugeiconsIcon: () => null }, '@hugeicons/core-free-icons': {},
    '@monkeyai/ui/components/dropdown-menu': { DropdownMenu: () => null },
    '@monkeyai/ui/components/dialog': { Dialog: ({children}: {children?: ReactNode}) => createElement('div', {}, children), DialogContent: ({children}: {children?: ReactNode}) => createElement('div', {className:'schedule-detail-dialog'}, children), DialogTitle: 'h1' },
    './ScheduleEditor': {}, '@/services/acp': acp,
    '@/features/sessions/store': { useSessions: (select: (s: object) => unknown) => select({ sessions: [], ready: true, notificationScope: {accountId:'a',serverUrl:'s'} }) },
    '@/features/schedules/data': { ...data, useScheduleData: () => ({ data: {plans:[plan,{...plan,id:'other'}],runs:history}, supported:true, refresh: async () => {} }), scheduleRequest: (name: string, params: Record<string,string>) => {
      if (name === 'runs') {
        lookups.push(params.run!)
        return offline ? Promise.reject(new Error('disconnected')) : Promise.resolve(rows)
      }
      assert.equal(name, 'run')
      requests.push(params.requestId!)
      return new Promise<object>((resolve,reject) => { finish = resolve; fail = reject })
    } },
  })
  const { SchedulesPage } = loader.load(loader.source('pages/SchedulesPage.tsx'))
  const render = () => act(async () => root.render(createElement(SchedulesPage)))
  await render()
  const button = () => document.querySelector<HTMLButtonElement>('.schedule-detail-dialog .schedule-create')!
  const click = async () => {
    assert.equal(button().textContent, i18n.t('schedule.run'))
    assert.equal(button().disabled, false)
    await act(async () => button().click())
    assert.equal(document.querySelector('.schedule-confirm'), null)
  }
  await click()
  for (const language of languages) {
    await act(async () => { await i18n.changeLanguage(language) })
    assert.equal(noticeArea.querySelector('p')?.textContent, i18n.t('schedule.submitting'))
    assert.equal(button().textContent, i18n.t('schedule.run'))
    assert.equal(requests.length, 1)
  }
  await click()
  assert.equal(requests.length, 1, '等待回执时连点只提交一次')
  await act(async () => finish({...run, id:requests[0], session:'first'}))
  assert.deepEqual(routes, ['/sessions/first?schedule=plan&run='+requests[0]])
  await click()
  rows[0]!.id = requests[1]!
  await act(async () => finish({...run,id:requests[1],status:'queued'}))
  assert.equal(noticeArea.querySelector('p')?.textContent, i18n.t('schedule.queued'))
  await click()
  assert.equal(requests.length, 2, '排队时再点也不会追加任务')
  assert.equal(button().textContent, i18n.t('schedule.run'))
  assert.equal(button().disabled, false)
  await act(async () => { await new Promise(resolve => setTimeout(resolve, 600)) })
  assert.equal(routes.at(-1), '/sessions/queued-chat?schedule=plan&run='+requests[1])
  await click()
  locationKey = 'elsewhere'
  await render()
  await act(async () => finish({...run,id:requests[2],session:'late'}))
  assert.equal(routes.length, 2)
  assert.equal(listeners.size, 0)
  await click()
  assert.equal(noticeArea.querySelector('p')?.textContent, i18n.t('schedule.checkingReceipt'))
  const id = requests.at(-1)!
  for (const notify of listeners) {
    notify({id:'earlier',plan:plan.id,session:'wrong'})
    notify({id,plan:'elsewhere',session:'wrong'})
    assert.equal(routes.length, 2)
    notify({id,plan:plan.id,session:'ready'})
  }
  assert.equal(routes.at(-1), '/sessions/ready?schedule=plan&run='+id, '不等提交回执或轮询即可跳转')
  assert.equal(hints.size, 0)
  await act(async () => finish({...run,id,session:'ready'}))
  assert.equal(routes.length, 3, '迟到的回执不重复跳转')

  await click()
  const lost = requests.at(-1)!, writes = requests.length
  await act(async () => fail(new Error('acp_timeout')))
  for (const language of languages) {
    await act(async () => { await i18n.changeLanguage(language) })
    const action = button().textContent!
    assert.equal(noticeArea.querySelector('output')?.textContent, i18n.t('schedule.runUnconfirmed', {action}))
    assert.ok(noticeArea.querySelector('output')?.textContent?.includes(action), language)
    assert.equal(requests.length, writes)
  }
  offline = true
  await click()
  assert.equal(lookups.at(-1),lost)
  assert.equal(requests.length,writes,'核对失败时不发送写请求')
  offline = false
  rows.push({...run,id:lost,session:'existing'})
  await click()
  assert.equal(routes.at(-1),'/sessions/existing?schedule=plan&run='+lost)
  assert.equal(requests.length,writes,'原任务已收到时只查不重发')

  await click()
  const unsent = requests.at(-1)!
  assert.notEqual(unsent,lost,'确认结果后才开始新一轮')
  await act(async () => fail(new Error('disconnected')))
  await click()
  assert.equal(lookups.at(-1),unsent)
  assert.equal(requests.length,writes+2)
  assert.equal(requests.at(-1),unsent,'查不到时只用原编号补交')
  await act(async () => finish({...run,id:unsent,session:'retried'}))

  await click()
  const accepted = requests.at(-1)!, count = requests.length
  offline = true
  await act(async () => finish({...run,id:accepted,status:'queued'}))
  await act(async () => { await i18n.changeLanguage('ja-JP'); await new Promise(resolve => setTimeout(resolve, 600)) })
  assert.equal(noticeArea.querySelector('output')?.textContent, i18n.t('schedule.runStatusUnavailable', {action:button().textContent}))
  assert.ok(noticeArea.querySelector('output')?.textContent?.includes('今すぐ実行'))
  offline = false
  rows.push({...run,id:accepted,session:'accepted-chat'})
  await click()
  assert.equal(routes.at(-1),'/sessions/accepted-chat?schedule=plan&run='+accepted)
  assert.equal(requests.length,count)
})

test('运行通知直接打开已有聊天，没有聊天的通知不提供打开入口', async t => {
  const dom = createMarkdownDom(), {createRoot} = await import('react-dom/client')
  const root = createRoot(document.body.appendChild(document.createElement('div')))
  t.after(async()=>{await act(async ()=>root.unmount()); dom.close()})
  const routes:string[] = [], actions:(()=>void)[] = []
  type Notice = {id:string;plan?:string;name:string;status:string;detail?:string;session?:string;body?:string}
  const native: {id:string;sessionId:string;body:string;kind:string;title:string}[] = [], bodies:(string|undefined)[] = [], alerts:string[] = []
  let emit!: (n:Notice)=>void
  let account: {id:string; server:{url:string}} | null = {id:'a', server:{url:'s'}}
  const abnormal = (_title:string, opts:{action?:{onClick:()=>void}}) => { if (opts.action) actions.push(opts.action.onClick) }
  let changed!: (changed:boolean)=>void
  const refreshes:boolean[] = []
  const acp = {onSchedulesChanged:(fn:typeof changed)=>{changed=fn;return ()=>{}},onScheduleFinished:(fn:typeof emit)=>{emit=fn;return ()=>{}}}
  const loader = createSourceLoader({
    'react-router':{useNavigate:()=> (url:string)=>routes.push(url)}, 'react-i18next':fakeTranslation(),
    '@/entities/account/store':{useAuth:{getState:()=>({account})}},
    'sonner':{toast:Object.assign(abnormal,{error:(title:string, opts:Parameters<typeof abnormal>[1])=>{alerts.push(title); abnormal(title,opts)},success:(title:string, opts:{description?:string;className:string;action?:{onClick:()=>void}})=>{
      assert.equal(title,'status.success'); assert.equal(opts.className,'session-toast')
      bodies.push(opts.description); if (opts.action) actions.push(opts.action.onClick)
    }})},
    '@/services/host':{host:{showSessionNotification:async (n:typeof native[number])=>{native.push(n);return true}}},
    '@/services/acp':acp,'./ScheduleEditor':{},'./ScheduleWeek':{},'./ScheduleRunActions':{},'@/features/sessions/store':{useSessions:{getState:()=>({refresh:async(force:boolean)=>{refreshes.push(force)},notificationScope:{accountId:'a',serverUrl:'s'}})}},
    '@hugeicons/react':{},'@hugeicons/core-free-icons':{},'@monkeyai/ui/components/dropdown-menu':{},'@monkeyai/ui/components/dialog':{},
  })
  const {ScheduleNotifications} = loader.load(loader.source('pages/SchedulesPage.tsx'))
  await act(async ()=>root.render(createElement(ScheduleNotifications)))
  await act(async()=>{changed(false);changed(true)})
  assert.deepEqual(refreshes,[true])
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
  emit({...common,id:'no-next-run',status:'failed',detail:'adaptive_decision_missing',session:'adaptive-chat'})
  assert.equal(alerts.at(-1),'schedule.adaptive_decision_missing')
  assert.equal(native.at(-1)?.kind,'error'); assert.equal(native.at(-1)?.title,'schedule.adaptive_decision_missing')
  assert.equal(bodies.length,4,'续排停止不能发成功提醒')
  for (const changed of [{id:'b',server:{url:'s'}}, {id:'a',server:{url:'other'}}, null]) {
    account = changed
    actions[0]!()
    assert.equal(routes.length,3,'切换账号、服务器或退出登录后旧通知不能打开聊天')
  }
})
