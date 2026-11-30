/**
 * [INPUT]: 依赖真实计划编辑表单、可控模型目录和保存请求。
 * [OUTPUT]: 验证模型、有效期与附件复制的写入参数。核对跨语言的间隔起点、远程草稿及重试。
 * [POS]: 工作台表单的协议回归。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { createRequire } from 'node:module'
import { act, createElement, Fragment } from 'react'
import { createMarkdownDom } from './helpers/markdown-dom.ts'
import { createSourceLoader, fakeTranslation, initTestI18n } from './helpers/load-source.ts'

const inlineClock = () => Array.from(document.querySelectorAll<HTMLInputElement>('.schedule-time-field [role=spinbutton]'), el => el.value).join(':')
const increaseHour = () => act(async () => {
  document.querySelector('.schedule-time-field [role=spinbutton]')!.dispatchEvent(new window.KeyboardEvent('keydown', {key:'ArrowUp', bubbles:true}))
})

test('切换模型时过滤档位，旧计划的无效档位必须重选，默认模型不会固化', async t => {
  const dom = createMarkdownDom(), { createRoot } = await import('react-dom/client')
  const root = createRoot(document.body.appendChild(document.createElement('div')))
  t.after(async () => { await act(async () => root.unmount()); dom.close() })
  const model = (id: string, model: string) => ({ id, model, protocol: 'anthropic', ready: true, display_name: id })
  const config = { models: { default_model_id: 'kimi', all: [model('kimi', 'kimi-k3@kimi'), model('generic', 'fixture')], status: { gatewayBaseUrl: '' } } }
  const useSettings = Object.assign((select: (s: {config: typeof config}) => unknown) => select({config}), {getState: () => ({config})})
  const saves: { spec: {model: string; effort: string} }[] = []
  const loader = createSourceLoader({
    'react-i18next': fakeTranslation(),
    '@/features/sessions/ConversationComposer': { ConversationComposer: ({modelControl,disabled}: {modelControl:React.ReactNode;disabled:boolean}) => createElement(Fragment,null,modelControl,createElement('button',{type:'submit',disabled})) },
    '@/widgets/session-controls/SessionControls': { SessionControls: ({onModelChange,onThinkingChange}: {onModelChange:(id:string)=>void;onThinkingChange:(v:{enabled:boolean;effort:string})=>void}) => createElement(Fragment,null,
      createElement('select',{'aria-label':'schedule.model',onChange:(e: {target:{value:string}})=>onModelChange(e.target.value)}, ...['','generic','kimi'].map(value=>createElement('option',{key:value,value}))),
      ...['max','medium'].map(value=>createElement('button',{key:value,type:'button','aria-label':value,onClick:()=>onThinkingChange({enabled:true,effort:value})},value))) },
    '@/widgets/capabilities/ExpertChip': { ExpertChip: () => null },
    '@/widgets/capabilities/ConversationCapabilities': { ConversationCapabilities: () => null },
    '@/widgets/capabilities/useCapabilitySelection': { useCapabilitySelection: () => ({ config: null, total: 0 }) },
    '@/widgets/capabilities/useDraftResourceChange': { useDraftResourceChange: () => () => {} },
    '@/widgets/capabilities/usePrepareSkillCommand': { usePrepareSkillCommand: () => async () => '' },
    '@/widgets/capabilities/capability-choices': { draftSkillCommands: () => [], replaceDraftChange: (_: unknown, next: unknown) => [next] },
    '@/features/projects/ProjectFolderSelect': { ProjectFolderSelect: () => null },
    '@/entities/workspace-search/search': { searchWorkspaceFiles: async () => ({ entries: [], indexed: 0, truncated: false }) },
    '@/features/settings/useSettingsDialog': { useSettingsDialog: () => ({ show() {} }) },
    '@monkeyai/ui/components/popover': { Popover: ({ open, children }: { open: boolean; children: React.ReactNode }) => createElement('div', { 'data-open': open }, children), PopoverTrigger: 'button', PopoverContent: ({ children }: { children: React.ReactNode }) => createElement('div', { role: 'dialog', 'aria-label': 'schedule.chooseValidity' }, children) },
    '@hugeicons/core-free-icons': { Tick02Icon: 'tick', UnfoldMoreIcon: 'unfold', ArrowUp01Icon: 'up', ArrowDown01Icon: 'down' },
    '@hugeicons/react': { HugeiconsIcon: () => null },
    '@/features/projects/store': {useProjects: () => []}, '@/features/settings/store': {useSettings},
    '@/features/schedules/data': {scheduleRequest: async (_: string, params: typeof saves[number]) => { saves.push(params) }},
  })
  const { ScheduleEditor } = loader.load(loader.source('pages/ScheduleEditor.tsx'))
  const plan = { id: 'fixture', revision: 1, enabled: false, rule: 'daily', clock: '09:00', zone: 'UTC', prompt: '测试', model:'', effort:'medium', notice:'none', project:'', newChat:true }
  await act(async () => root.render(createElement(ScheduleEditor,{plan,close() {},saved() {}})))
  const selectModel = document.querySelector<HTMLSelectElement>('select[aria-label="schedule.model"]')!, save = document.querySelector<HTMLButtonElement>('button[type=submit]')!
  async function choose(el: HTMLSelectElement, value: string) {await act(async () => {el.value=value; el.dispatchEvent(new window.Event('change', {bubbles:true}))})}
  const clickEffort = (value:string) => act(async ()=>document.querySelector<HTMLButtonElement>(`button[aria-label="${value}"]`)!.click())
  assert.equal(save.disabled,true)
  await clickEffort('max'); await act(async () => { save.click() }); assert.equal(saves[0]?.spec.model,''); assert.equal(saves[0]?.spec.effort,'max')
  await choose(selectModel,'generic'); await clickEffort('medium'); await act(async()=>save.click()); assert.equal(saves[1]?.spec.effort,'medium')
  await choose(selectModel,'kimi'); await act(async()=>save.click()); assert.equal(saves[2]?.spec.effort,'default')
})

function loadValidityEditor(scheduleRequest: (name: string, params: Record<string, unknown>) => Promise<unknown>, overrides: Record<string, unknown> = {}) {
  const loader = createSourceLoader({
    'react-i18next': fakeTranslation(),
    '@/features/sessions/ConversationComposer': { ConversationComposer: () => null },
    '@/widgets/session-controls/SessionControls': { SessionControls: () => null },
    '@/widgets/capabilities/ExpertChip': { ExpertChip: () => null },
    '@/widgets/capabilities/ConversationCapabilities': { ConversationCapabilities: () => null },
    '@/widgets/capabilities/useCapabilitySelection': { useCapabilitySelection: () => ({ config: null, total: 0 }) },
    '@/widgets/capabilities/useDraftResourceChange': { useDraftResourceChange: () => () => {} },
    '@/widgets/capabilities/usePrepareSkillCommand': { usePrepareSkillCommand: () => async () => '' },
    '@/widgets/capabilities/capability-choices': { draftSkillCommands: () => [], replaceDraftChange: (_: unknown, next: unknown) => [next] },
    '@/features/projects/ProjectFolderSelect': { ProjectFolderSelect: () => null },
    '@/entities/workspace-search/search': { searchWorkspaceFiles: async () => ({ entries: [], indexed: 0, truncated: false }) },
    '@/features/settings/useSettingsDialog': { useSettingsDialog: () => ({ show() {} }) },
    '@monkeyai/ui/components/popover': { Popover: ({ open, children }: { open: boolean; children: React.ReactNode }) => createElement('div', { 'data-open': open }, children), PopoverTrigger: 'button', PopoverContent: ({ children }: { children: React.ReactNode }) => createElement('div', { role: 'dialog', 'aria-label': 'schedule.chooseValidity' }, children) },
    '@hugeicons/core-free-icons': { Tick02Icon: 'tick', UnfoldMoreIcon: 'unfold', ArrowUp01Icon: 'up', ArrowDown01Icon: 'down' },
    '@hugeicons/react': { HugeiconsIcon: () => null },
    '@/features/projects/store': {useProjects: () => []}, '@/features/settings/store': {useSettings: Object.assign(() => null, {getState: () => ({config: null, load: async () => {}})})},
    '@/features/schedules/data': {scheduleRequest, dateText: (n: number) => new Date(n).toISOString()},
    ...overrides,
  })
  return loader.load(loader.source('pages/ScheduleEditor.tsx')).ScheduleEditor
}

test('远程计划的设备、阿拉伯时刻与保存冲突在十语切换中保留，重试沿用原修订', async t => {
  const dom = createMarkdownDom(), {createRoot} = await import('react-dom/client')
  const languages = ['ja-JP','zh-CN','en-US','zh-TW','ko-KR','es-419','fr-FR','de-DE','ru-RU','ar']
  const i18n = await initTestI18n(...languages)
  const root = createRoot(document.body.appendChild(document.createElement('div')))
  t.after(async () => { await act(async () => root.unmount()); dom.close() })
  const writes: Record<string, unknown>[] = []
  const plan = {id:'remote-plan', revision:7, enabled:false, rule:'interval:30m', clock:'09:00', zone:'Asia/Tokyo',
    name:'Tokyo · الصباح', prompt:'ورشة 東京', effort:'default', startDate:'2099-11-23'}
  const deviceName = '東京 · Studio'
  const source = createSourceLoader({'@/services/acp': {}})
  const api = source.load(source.source('features/schedules/data.ts'))
  const save = async (name:string, params:Record<string,unknown>) => {
    assert.equal(name, 'save')
    writes.push(params)
    if (writes.length === 1) throw new Error('schedule_conflict')
  }
  const Editor = loadValidityEditor(save, {
    'react-i18next': createRequire(import.meta.url)('react-i18next'),
    '@/features/schedules/data': {...api, scheduleRequest:save},
  })
  await act(async () => root.render(createElement(Editor, {plan, deviceName, fields:true, intervals:true, close(){}, saved(){}})))
  const hour = document.getElementById('schedule-start-hour') as HTMLInputElement
  const paste = new window.Event('paste', {bubbles:true, cancelable:true})
  Object.defineProperty(paste,'clipboardData',{value:{getData:()=>'١٣:٤٥'}})
  await act(async () => { hour.dispatchEvent(paste) })
  const submit = () => act(async () => document.querySelector<HTMLButtonElement>('button.schedule-primary')!.click())
  await submit()
  await act(async () => document.querySelector<HTMLButtonElement>('.schedule-validity-trigger')!.click())
  const selectedDates = () => Array.from(document.querySelectorAll('.schedule-validity-grid [aria-pressed=true]'), el => el.getAttribute('data-date'))
  const initialSelection = selectedDates()
  assert.ok(initialSelection.includes(plan.startDate))
  const firstDays: Record<string, number> = {
    'ja-JP': 0, 'zh-CN': 1, 'en-US': 0, 'zh-TW': 0, 'ko-KR': 0,
    'es-419': 1, 'fr-FR': 1, 'de-DE': 1, 'ru-RU': 1, ar: 6,
  }
  for (const lang of languages) {
    await act(async () => { await i18n.changeLanguage(lang) })
    const grid = document.querySelector('.schedule-validity-grid')!
    const firstCell = new Date(grid.querySelector('button')!.getAttribute('data-date') + 'T12:00:00')
    assert.equal(firstCell.getDay(), firstDays[lang], lang)
    assert.equal(grid.querySelector('small')!.textContent, firstCell.toLocaleDateString(lang, { weekday: lang.startsWith('zh') ? 'narrow' : 'short' }))
    assert.deepEqual(selectedDates(), initialSelection)
    assert.equal(document.querySelector('[role=alert]')?.textContent, i18n.t('schedule.conflict'))
    assert.equal(document.querySelector('.schedule-editor bdi')?.textContent, deviceName)
    const zone = [...document.querySelectorAll('.schedule-editor bdi')].find(node => node.textContent === plan.zone)
    assert.ok(zone?.parentElement?.textContent?.includes(i18n.t('schedule.timeZone')), lang)
    assert.equal(document.querySelector<HTMLInputElement>('.schedule-task-title')?.value, plan.name)
    assert.equal(document.querySelector('.schedule-clock-face')?.getAttribute('dir'), 'ltr')
    const start = new Intl.DateTimeFormat(lang, {timeZone:'Asia/Tokyo', dateStyle:'long', timeStyle:'short'}).format(Date.UTC(2099,10,23,4,45))
    const interval = document.querySelector<HTMLInputElement>('#schedule-interval-amount')!
    assert.equal(interval.value, (30).toLocaleString(lang, { useGrouping: false }), lang)
    assert.equal(interval.getAttribute('aria-valuenow'), '30')
    assert.equal(document.querySelector('#schedule-interval-origin')?.textContent, i18n.t('schedule.intervalFrom', {start}), lang)
    assert.deepEqual(Array.from(document.querySelectorAll('.schedule-clock-face input'), el => el.getAttribute('aria-valuenow')), ['13','45'])
    assert.equal(hour.getAttribute('aria-valuetext'), new Intl.NumberFormat(lang,{style:'unit',unit:'hour',unitDisplay:'long'}).format(13))
    assert.equal(writes.length,1)
  }
  await submit()
  assert.deepEqual(writes[1], writes[0])
  assert.equal(writes[1]?.revision,7)
  const spec = writes[1]?.spec as typeof plan
  assert.deepEqual([spec.rule,spec.name,spec.startDate,spec.clock,spec.zone], [plan.rule,plan.name,plan.startDate,'13:45',plan.zone])
})

test('错误旧规则和缺失执行时刻可重选，取消不写入，保存后只保留新规则', async t => {
  const dom=createMarkdownDom(), {createRoot}=await import('react-dom/client')
  const root=createRoot(document.body.appendChild(document.createElement('div')))
  t.after(async()=>{await act(async()=>root.unmount());dom.close()})
  const writes:Record<string,unknown>[]=[]
  const Editor=loadValidityEditor(async(method,params)=>{if(method==='save')writes.push(params.spec as Record<string,unknown>);return Date.now()+3_600_000})
  const plan={id:'broken',revision:2,prompt:'检查',clock:'09:00',zone:'Asia/Shanghai',effort:'default',startDate:'2099-11-27',endDate:'2099-11-27'}
  const render=(key:string,data:Record<string,unknown>)=>act(async()=>root.render(createElement(Editor,{key,plan:{...plan,...data},intervals:true,fields:true,close(){},saved(){}})))
  const trigger=()=>document.querySelector<HTMLButtonElement>('[aria-label="schedule.rule"]')!
  const save=()=>document.querySelector<HTMLButtonElement>('.schedule-primary')!
  const pick=async()=>{await act(async()=>trigger().click());await dom.settle();const options=[...document.querySelectorAll<HTMLElement>('[role=option]')];assert.ok(!options.some(el=>el.textContent==='schedule.once'||el.textContent==='schedule.customRule'));const daily=options.find(el=>el.textContent==='schedule.daily')!;await act(async()=>{daily.dispatchEvent(new window.MouseEvent('pointerdown',{bubbles:true}));daily.click()})}
  for(const [rule,enabled] of [['bad-rule',false],['once',true]] as const){
    const data={rule,enabled,at:0}; await render(rule,data)
    assert.equal(trigger().disabled,false); assert.equal(trigger().textContent,'schedule.chooseRule'); assert.equal(save().disabled,true)
    const count=writes.length; await pick(); await act(async()=>save().form!.querySelector<HTMLButtonElement>('footer > button[type=button]')!.click());assert.equal(writes.length,count)
    await render(rule+'-retry',data);await pick();await act(async()=>save().click())
    const spec=writes[count]!;assert.deepEqual([spec.rule,spec.clock,spec.startDate,spec.endDate,spec.at],['daily','09:00','2099-11-27','2099-11-27',undefined])
    await render(rule+'-saved',spec);assert.equal(trigger().textContent,'schedule.daily')
  }
})

test('任务只保存明确选择的媒体用途，重开保留选择', async t => {
  const dom = createMarkdownDom(), {createRoot} = await import('react-dom/client')
  const root = createRoot(document.body.appendChild(document.createElement('div')))
  t.after(async () => { await act(async () => root.unmount()); dom.close() })
  type Choices = { image?: string; video?: string }
  const config = {models:{all:[],default_image_model_id:'image-a',default_video_model_id:'video-a'}}
  const saves: {mediaModels?: Choices}[] = []
  const Editor = loadValidityEditor(async (_, args) => saves.push(args.spec as typeof saves[number]), {
    '@/features/settings/store': {useSettings:Object.assign((select:(s:{config:typeof config})=>unknown)=>select({config}),{getState:()=>({config})})},
    '@/features/sessions/ConversationComposer': {ConversationComposer:({modelControl}:{modelControl:React.ReactNode})=>modelControl},
    '@/widgets/session-controls/SessionControls': {SessionControls:({media}:{media?:{value:Choices;onChange:(v:Choices)=>void}})=>media && createElement(Fragment,null,...(['image','video'] as const).map(kind=>createElement('button',{key:kind,id:kind,type:'button',onClick:()=>media.onChange({[kind]:kind+'-b'})},media.value[kind])))},
  })
  const plan = {id:'draft',revision:0,enabled:false,rule:'daily',clock:'09:00',zone:'UTC',prompt:'生成配图',effort:'default'}
  const render = (key:string, mediaModelsEnabled:boolean, spec = {})=>act(async()=>root.render(createElement(Editor,{key,plan:{...plan,...spec},mediaModelsEnabled,close(){},saved(){}})))
  const click = (selector:string)=>act(async()=>document.querySelector<HTMLButtonElement>(selector)!.click())
  await render('old',false); assert.equal(document.querySelector('#image'),null)
  await render('new',true); await click('.schedule-primary'); assert.equal(saves[0].mediaModels,undefined)
  await click('#video'); await click('.schedule-primary'); assert.deepEqual(saves[1].mediaModels,{video:'video-b'})
  await render('reopen',true,saves[1]); assert.equal(document.querySelector('#video')?.textContent,'video-b'); assert.equal(document.querySelector('#image')?.textContent,'image-a')
  await click('#image'); await click('.schedule-primary'); assert.deepEqual(saves[2].mediaModels,{video:'video-b',image:'image-b'})
})

test('从每天的重复菜单切换到间隔；未升级的运行时不显示入口', async t => {
  const dom=createMarkdownDom(), {createRoot}=await import('react-dom/client')
  const root=createRoot(document.body.appendChild(document.createElement('div')))
  t.after(async()=>{await act(async ()=>root.unmount());dom.close()})
  const previews:string[]=[]
  const Editor=loadValidityEditor(async(method,params)=>{if(method==='preview')previews.push(String(params.rule));return Date.now()+3600000})
  const plan={id:'fixture',revision:0,enabled:true,rule:'daily',clock:'09:00',zone:'UTC',prompt:'看盘',effort:'default',notice:'all'}
  for(const intervals of [false,true]) {
    await act(async()=>root.render(createElement(Editor,{key:String(intervals),plan,fields:true,intervals,close(){},saved(){}})))
    const trigger=document.querySelector<HTMLButtonElement>('[aria-label="schedule.rule"]')!
    assert.equal(trigger.textContent,'schedule.daily'); await act(async()=>trigger.click()); await dom.settle()
    assert.equal(trigger.getAttribute('aria-expanded'),'true')
    const option=[...document.querySelectorAll<HTMLElement>('[role=option]')].find(el=>el.textContent==='schedule.interval')
    assert.equal(!!option,intervals)
    if(option) {
      await act(async()=>{option.dispatchEvent(new window.MouseEvent('pointerdown',{bubbles:true}));option.click()})
      assert.equal(trigger.textContent,'schedule.interval');assert.equal(previews.at(-1),'interval:15m')
      assert.equal(document.querySelector<HTMLInputElement>('#schedule-interval-amount')?.value,'15')
    }
  }
})

test('编辑间隔时预览与保存用相同单位，无效值不发请求', async t => {
  const dom = createMarkdownDom(), {createRoot} = await import('react-dom/client')
  const root = createRoot(document.body.appendChild(document.createElement('div')))
  t.after(async()=>{await act(async ()=>root.unmount());dom.close()})
  const previews:string[]=[], saves:Record<string,unknown>[]=[]
  const Editor=loadValidityEditor(async(method,params)=>{
    if(method==='preview'){previews.push(String(params.rule));return Date.now()+3600000}
    if(method==='save')saves.push(params.spec as Record<string,unknown>)
  })
  const plan={id:'fixture',revision:1,enabled:true,rule:'interval:2h',startDate:'2026-11-23',clock:'09:30',zone:'UTC',prompt:'看盘',effort:'default',notice:'all'}
  await act(async()=>root.render(createElement(Editor,{plan,fields:true,intervals:true,close(){},saved(){}})))
  const input=document.querySelector<HTMLInputElement>('#schedule-interval-amount')!, unit=document.querySelector<HTMLButtonElement>('.schedule-unit-trigger')!, save=document.querySelector<HTMLButtonElement>('.schedule-primary')!
  const change=async(value:string)=>act(async()=>{Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype,'value')!.set!.call(input,value);input.dispatchEvent(new window.Event('input',{bubbles:true}))})
  assert.deepEqual([input.value,unit.textContent,previews.at(-1)],['2','schedule.hours','interval:2h'])
  await change('0'); assert.equal(save.disabled,true);assert.deepEqual(previews,['interval:2h'])
  for (const invalid of ['１００００', '١٫٥', '1e2']) {
    await change(invalid)
    assert.equal(input.getAttribute('aria-invalid'), 'true')
    assert.equal(save.disabled, true)
    assert.deepEqual(previews, ['interval:2h'])
  }
  await change('１４')
  assert.equal(previews.at(-1), 'interval:14h')
  await act(async () => input.dispatchEvent(new window.KeyboardEvent('keydown', { key: 'ArrowDown', bubbles: true })))
  assert.equal(previews.at(-1), 'interval:13h')
  await change('١۵'); await act(async()=>unit.click()); await dom.settle()
  const options=[...document.querySelectorAll<HTMLElement>('.schedule-unit-menu [role=option]')]
  assert.deepEqual(options.map(el=>el.textContent),['schedule.minutes','schedule.hours'])
  assert.equal(options[1].getAttribute('aria-selected'),'true')
  await act(async()=>{options[0].dispatchEvent(new window.MouseEvent('pointerdown',{bubbles:true}));options[0].click()})
  assert.equal(unit.textContent,'schedule.minutes');assert.equal(unit.getAttribute('aria-expanded'),'false')
  assert.equal(previews.at(-1),'interval:15m');await act(async()=>save.click());assert.equal(saves[0]?.rule,'interval:15m');assert.equal(saves[0]?.startDate,plan.startDate)
})

test('长期有效点开后是双月日历，不是禁用下拉', async t => {
  t.mock.timers.enable({apis:['Date'], now:new Date(2026,10,23,10)})
  const dom = createMarkdownDom(), { createRoot } = await import('react-dom/client')
  const root = createRoot(document.body.appendChild(document.createElement('div')))
  t.after(async () => { await act(async () => root.unmount()); dom.close() })
  const ScheduleEditor = loadValidityEditor(async () => 0)
  const plan = { id: 'fixture', revision: 1, enabled: false, rule: 'daily', clock: '17:32', zone: 'UTC', prompt: '测试', model:'', effort:'default', notice:'none', project:'', newChat:true, startDate:'2026-11-23' }
  await act(async () => root.render(createElement(ScheduleEditor,{plan,fields:true,close() {},saved() {}})))
  const trigger = document.querySelector<HTMLButtonElement>('button[aria-label="schedule.validDate"]')!
  assert.equal(trigger.textContent?.includes('schedule.validityLong'), true)
  assert.equal(document.querySelector('select[aria-label="schedule.validity"]'), null)
  await act(async () => { trigger.click() })
  const panel = trigger.parentElement!.querySelector('[role=dialog]')!
  assert.equal(panel.querySelector('input[type=time]'),null)
  assert.ok(!trigger.textContent?.includes('17:32'))
  assert.equal(inlineClock(),'17:32')
  assert.equal(document.querySelector('.schedule-time-field button, .schedule-time-field [role=dialog]'),null)
  assert.equal(panel.querySelectorAll('section').length, 2)
  assert.equal(panel.querySelector('small')?.textContent, '一')
  await act(async ()=>panel.querySelector<HTMLButtonElement>('[data-endpoint=end]')!.click())
  const day = [...panel.querySelectorAll('button')].find(button => button.textContent === '29' && !button.hasAttribute('data-other'))!
  day.dispatchEvent(new window.MouseEvent('pointerdown', { bubbles: true }))
  await act(async () => { day.click() })
  assert.equal(trigger.getAttribute('aria-expanded'), 'true')
  assert.ok(trigger.textContent?.includes('schedule.validityLong'))
  const confirm=panel.querySelector<HTMLButtonElement>('.schedule-range-apply')!
  assert.equal(confirm.textContent,'schedule.confirm')
  await act(async ()=>confirm.click())
  assert.equal(trigger.getAttribute('aria-expanded'), 'false')
  const expected='2026/11/23 – 2026/11/29'
  assert.ok(trigger.textContent?.includes(expected))
  await act(async ()=>trigger.click())
  await act(async ()=>confirm.click())
  assert.ok(trigger.textContent?.includes(expected),'收起日历不得清除截止日')
  await act(async ()=>trigger.click())
  await act(async ()=>panel.querySelector<HTMLButtonElement>('.schedule-validity-clear')!.click())
  assert.ok(trigger.textContent?.includes(expected),'长期有效也需要确认')
  await act(async ()=>confirm.click())
  assert.ok(trigger.textContent?.includes('schedule.validityLong'))
  const rule = document.querySelector('.schedule-task-row [aria-label="schedule.rule"]')!
  assert.equal(rule.textContent?.includes('schedule.daily'), true)
  assert.equal(document.querySelector('.schedule-rule-picker'), null)
})

test('页面新建任务可从新聊天切换到复用聊天，重开编辑时保留选择和通知', async t => {
  const dom = createMarkdownDom(), {createRoot} = await import('react-dom/client')
  const root = createRoot(document.body.appendChild(document.createElement('div')))
  t.after(async () => {await act(async ()=>root.unmount()); dom.close()})
  const writes: Record<string,unknown>[] = []
  const ScheduleEditor = loadValidityEditor(async (method, params)=>{if(method==='save')writes.push(params);return 0})
  const plan = {id:'fixture',revision:0,enabled:false,rule:'daily',clock:'09:00',zone:'UTC',prompt:'提醒我睡觉',effort:'default',notice:'important',newChat:true}
  const render = (data: typeof plan) => act(async()=>root.render(createElement(ScheduleEditor,{key:data.revision,plan:data,close(){},saved(){}})))
  const destination = () => document.querySelector<HTMLButtonElement>('[aria-label="schedule.automaticDestination"]')!
  await render(plan)
  assert.equal(document.querySelector('.schedule-notice-row, #plan-options, [aria-controls="plan-options"]'),null)
  assert.equal(destination().textContent,'schedule.freshChat')
  await act(async()=>destination().click()); await dom.settle()
  const reuse = [...document.querySelectorAll<HTMLElement>('[role=option]')].find(el=>el.textContent==='schedule.originalChat')!
  await act(async()=>{reuse.dispatchEvent(new window.MouseEvent('pointerdown',{bubbles:true}));reuse.click()})
  await act(async()=>document.querySelector<HTMLButtonElement>('.schedule-primary')!.click())
  const spec = writes[0]?.spec as typeof plan
  assert.equal(spec.notice,'important')
  assert.equal(spec.newChat,false)
  await render({...plan,...spec,revision:1})
  assert.equal(destination().textContent,'schedule.originalChat')
})

test('编辑已有有效期可以将月底提前，并按新的截止日预览和保存', async t => {
  t.mock.timers.enable({apis:['Date'], now:Date.UTC(2026,10,23,10)})
  const dom = createMarkdownDom(), {createRoot} = await import('react-dom/client')
  const root = createRoot(document.body.appendChild(document.createElement('div')))
  t.after(async () => {await act(async ()=>root.unmount()); dom.close()})
  const previews:unknown[] = [], saves:unknown[] = []
  const Editor = loadValidityEditor(async (method, args)=>{
    if(method==='preview'){assert.ok(!('endClock' in args));previews.push(args.endDate);return Date.UTC(2026,10,24,9)}
    if(method==='save'){
      const spec = args.spec as Record<string,unknown>
      assert.ok(!('endClock' in spec)); saves.push(spec.endDate)
    }
  })
  const plan = {id:'fixture',revision:1,enabled:true,rule:'daily',clock:'09:00',endClock:'17:00',zone:'UTC',prompt:'提醒',effort:'default',notice:'all',startDate:'2026-11-23',endDate:'2026-11-30'}
  await act(async()=>root.render(createElement(Editor,{plan,fields:true,close(){},saved(){}})))
  const trigger = document.querySelector<HTMLButtonElement>('.schedule-validity-trigger')!
  await act(async ()=>trigger.click())
  await act(async ()=>document.querySelector<HTMLButtonElement>('[data-endpoint=end]')!.click())
  const days = [...document.querySelectorAll<HTMLButtonElement>('.schedule-validity-grid button:not([data-other])')]
  assert.equal(days.find(b=>b.textContent==='22')!.disabled,true)
  await act(async()=>days.find(b=>b.textContent==='25')!.click())
  assert.equal(trigger.getAttribute('aria-expanded'),'true')
  assert.equal(previews.at(-1),'2026-11-30')
  await act(async()=>trigger.parentElement!.querySelector<HTMLButtonElement>('.schedule-range-apply')!.click())
  assert.equal(trigger.getAttribute('aria-expanded'),'false')
  assert.equal(previews.at(-1),'2026-11-25')
  await act(async()=>document.querySelector<HTMLButtonElement>('.schedule-primary')!.click())
  assert.deepEqual(saves,['2026-11-25'])
})

for (const [title,revision,endDate,expectedEnd] of [
  ['新建长期计划',0,undefined,undefined],
  ['已保存的单日计划',1,'2026-11-24','2026-11-23'],
  ['已保存的多日计划',1,'2026-11-30','2026-11-30'],
  ['已保存的长期计划',1,undefined,undefined],
] as const) test(title+'可以从明天提前到今天 22:00，预览和保存一致', async t => {
  const dom = createMarkdownDom(), {createRoot} = await import('react-dom/client')
  const root = createRoot(document.body.appendChild(document.createElement('div')))
  t.after(async () => {await act(async ()=>root.unmount()); dom.close()})
  t.mock.timers.enable({apis:['Date'], now:Date.parse('2026-11-23T20:00:00+08:00')})
  const writes:Record<string,unknown>[] = [], previews:Record<string,unknown>[] = []
  const Editor = loadValidityEditor(async (method, params)=>{
    if(method==='preview'){previews.push(params);return Date.parse(params.startDate+'T22:00:00+08:00')}
    if(method==='save')writes.push(params.spec as Record<string,unknown>)
  })
  const plan = {id:'draft', revision, enabled:true, rule:'weekdays', clock:'22:00', zone:'Asia/Shanghai', prompt:'提醒', effort:'default', startDate:'2026-11-24',endDate}
  await act(async()=>root.render(createElement(Editor,{plan,fields:true,close(){},saved(){}})))
  await act(async ()=>document.querySelector<HTMLButtonElement>('.schedule-validity-trigger')!.click())
  const days=[...document.querySelectorAll<HTMLButtonElement>('.schedule-validity-grid button:not([data-other])')]
  assert.equal(days.find(b=>b.textContent==='22')!.disabled,true)
  const today=days.find(b=>b.textContent==='23')!
  assert.equal(today.disabled,false)
  await act(async()=>today.click())
  await act(async()=>document.querySelector<HTMLButtonElement>('.schedule-validity-trigger')!.parentElement!.querySelector<HTMLButtonElement>('.schedule-range-apply')!.click())
  await act(async()=>document.querySelector<HTMLButtonElement>('.schedule-primary')!.click())
  assert.equal(writes.length,1)
  for(const spec of [previews.at(-1)!,writes[0]!])assert.deepEqual([spec.startDate,spec.endDate,spec.clock],['2026-11-23',expectedEnd,'22:00'])
})

for(const [name,revision,endDate,expectedEnd] of [
  ['新建长期任务',0,undefined,undefined], ['编辑多日任务',1,'2026-11-28','2026-11-28'], ['编辑单日任务',1,'2026-11-24','2026-11-25'],
] as const) test(name+'可以从明天 16:30 开始，预览与保存使用同一范围',async t=>{
  const dom=createMarkdownDom(), {createRoot}=await import('react-dom/client'), root=createRoot(document.body.appendChild(document.createElement('div')))
  t.after(async()=>{await act(async ()=>root.unmount());dom.close()})
  t.mock.timers.enable({apis:['Date'],now:new Date(2026,10,24,10)})
  const previews:Record<string,unknown>[]=[], writes:Record<string,unknown>[]=[]
  const Editor=loadValidityEditor(async(method,args)=>{if(method==='save')writes.push(args.spec as Record<string,unknown>);if(method==='preview')previews.push(args);return new Date(2026,10,25,16,30).getTime()})
  const plan={id:'test',revision,enabled:true,rule:'interval:5m',startDate:'2026-11-24',endDate,clock:'16:30',zone:'Asia/Shanghai',prompt:'提醒',effort:'default'}
  await act(async()=>root.render(createElement(Editor,{plan,fields:true,intervals:true,close(){},saved(){}})))
  const click=async(selector:string)=>act(async()=>document.querySelector<HTMLButtonElement>(selector)!.click())
  await click('.schedule-validity-trigger');assert.equal(document.querySelector('[data-endpoint=start]')?.getAttribute('aria-pressed'),'true')
  await click('[data-date="2026-11-25"]:not([data-other])');assert.ok(document.querySelector('#schedule-validity-value')!.textContent!.includes('2026/11/24'))
  assert.equal(document.querySelector('[data-endpoint=end]')?.getAttribute('aria-pressed'),'true');assert.equal(document.querySelector<HTMLButtonElement>('[data-date="2026-11-24"]:not([data-other])')!.disabled,true)
  await act(async()=>document.querySelector<HTMLButtonElement>('.schedule-validity-trigger')!.parentElement!.querySelector<HTMLButtonElement>('.schedule-range-apply')!.click());await click('.schedule-primary');assert.equal(writes.length,1)
  for(const spec of [previews.at(-1)!,writes[0]!])assert.deepEqual([spec.startDate,spec.endDate,spec.clock,spec.rule],['2026-11-25',expectedEnd,'16:30','interval:5m'])
})

test('单日提醒过点不可提交；预览失败可重试，延长有效期后保留指令并创建', async t => {
  t.mock.timers.enable({apis:['Date'], now:new Date(2026,10,23,10)})
  const dom = createMarkdownDom(), {createRoot} = await import('react-dom/client')
  const root = createRoot(document.body.appendChild(document.createElement('div')))
  t.after(async () => {await act(async ()=>root.unmount()); dom.close()})
  const day = '2026-11-23', next = Date.UTC(2026,10,24,9)
  const plan = {id:'fixture', revision:0, enabled:true, rule:'daily', clock:'09:00', zone:'UTC', prompt:'提醒我吃饭', effort:'default', startDate:day, endDate:day}
  let finish!: (n:number)=>void, fail!: ()=>void, saved = 0
  const writes: Record<string, unknown>[] = []
  const ScheduleEditor = loadValidityEditor(async (method, params) => {
    if (method === 'preview') return new Promise<number>((resolve,reject)=>{finish=resolve; fail=()=>reject(new Error('offline'))})
    assert.equal(method, 'save'); writes.push(params)
  })
  await act(async ()=>root.render(createElement(ScheduleEditor,{plan,fields:true,close(){},saved(){saved++}})))
  const submit = () => document.querySelector<HTMLButtonElement>('.schedule-primary')!
  const hint = () => document.querySelector('#schedule-timing-note')!.textContent!
  assert.equal(submit().disabled,true); assert.match(hint(),/checkingNext/)
  await act(async ()=>fail()); assert.equal(submit().disabled,true); assert.match(hint(),/previewError/)
  await act(async ()=>document.querySelector<HTMLButtonElement>('.schedule-retry-preview')!.click())
  await act(async ()=>finish(0)); assert.match(hint(),/noFutureHint/); assert.equal(submit().disabled,true)
  assert.equal(inlineClock(),'09:00')
  await act(async ()=>{submit().click(); submit().form!.requestSubmit()}); assert.equal(saved,0); assert.equal(writes.length,0)
  await act(async ()=>document.querySelector<HTMLButtonElement>('.schedule-validity-trigger')!.click())
  await act(async ()=>document.querySelector<HTMLButtonElement>('[data-endpoint=end]')!.click())
  const tomorrow = [...document.querySelectorAll<HTMLButtonElement>('.schedule-validity-grid button:not([data-other])')].find(b=>b.textContent==='24')!
  await act(async ()=>tomorrow.click()); assert.equal(submit().disabled,true)
  await act(async()=>document.querySelector<HTMLButtonElement>('.schedule-validity-trigger')!.parentElement!.querySelector<HTMLButtonElement>('.schedule-range-apply')!.click())
  await act(async ()=>finish(next)); assert.equal(submit().disabled,false); assert.match(hint(),/2026-11-24/)
  assert.equal(submit().textContent,'schedule.create'); await act(async ()=>submit().click()); assert.equal(saved,1)
  const spec = writes[0]!.spec as typeof plan
  assert.deepEqual([spec.endDate,spec.clock,spec.prompt],['2026-11-24','09:00','提醒我吃饭'])
})

for (const single of [true,false]) test(single ? '弹窗跨过最后一刻后自动提示改期' : '休眠后切回重复计划自动显示下一期', async t=>{
  const due = Date.UTC(2026,10,23,22), tomorrow = due + 86_400_000
  const dom = createMarkdownDom(), {createRoot} = await import('react-dom/client')
  const root = createRoot(document.body.appendChild(document.createElement('div')))
  t.after(async()=>{await act(async ()=>root.unmount());dom.close()})
  t.mock.timers.enable({apis:['Date','setTimeout'], now:due-60_000})
  let previews=0, writes=0, resolveNext!: (value:number)=>void
  const Editor=loadValidityEditor(async method=>{
    if(method==='save'){writes++;return}
    if(++previews===1)return due
    return new Promise<number>(resolve=>{resolveNext=resolve})
  })
  const plan={id:'draft',revision:0,enabled:true,rule:'daily',clock:'22:00',zone:'UTC',prompt:'提醒',effort:'default',startDate:'2026-11-23',endDate:single?'2026-11-23':''}
  await act(async()=>root.render(createElement(Editor,{plan,fields:true,close(){},saved(){}})))
  const submit=document.querySelector<HTMLButtonElement>('.schedule-primary')!
  const hint=()=>document.querySelector('#schedule-timing-note')!.textContent!
  assert.equal(submit.disabled,false)
  if(single) await act(async()=>t.mock.timers.tick(60_000))
  else await act(async()=>{t.mock.timers.setTime(due+1);window.dispatchEvent(new window.Event('focus'))})
  assert.equal(previews,2);assert.equal(submit.disabled,true);assert.match(hint(),/checkingNext/)
  await act(async()=>submit.form!.requestSubmit());assert.equal(writes,0)
  await act(async()=>resolveNext(single?0:tomorrow))
  assert.equal(submit.disabled,single);assert.match(hint(),single?/noFutureHint/:/2026-11-24T22:00/)
})

test('来自聊天的工作日 cron 使用标准编辑框，只改标题保留原规则、期限和会话归属', async t => {
  const dom=createMarkdownDom(), {createRoot}=await import('react-dom/client')
  const root=createRoot(document.body.appendChild(document.createElement('div')))
  t.after(async()=>{await act(async()=>root.unmount());dom.close()})
  const writes:Record<string,unknown>[]=[]
  const Editor=loadValidityEditor(async(method,args)=>{if(method==='save') writes.push(args.spec as Record<string,unknown>);return Date.now()+3600000})
  const plan={id:'chat-plan',revision:3,name:'起床',prompt:'提醒我起床',rule:'cron:0 9 * * 1-5',clock:'09:00',zone:'Asia/Shanghai',enabled:true,newChat:true,originSession:'chat-1',runMode:'auto',effort:'default',notice:'all',expiresAt:Date.now()+7200000}
  const render=async(key:string,data:Record<string,unknown>)=>act(async()=>root.render(createElement(Editor,{key,plan:{...plan,...data},fields:true,close(){},saved(){}})))
  await render('simple',{})
  assert.ok(document.querySelector('.schedule-prompt-entry'));assert.equal(document.querySelector('[aria-label="schedule.rule"]')?.textContent,'schedule.weekdays');assert.equal(inlineClock(),'09:00');assert.equal(document.querySelector('[aria-label="schedule.cronRule"]'),null)
  const title=document.querySelector<HTMLInputElement>('.schedule-task-title')!;await act(async()=>{Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype,'value')!.set!.call(title,'工作日提醒');title.dispatchEvent(new window.Event('input',{bubbles:true}))});await act(async()=>document.querySelector<HTMLButtonElement>('.schedule-primary')!.click());assert.deepEqual([writes[0]?.name,writes[0]?.rule,writes[0]?.expiresAt,writes[0]?.originSession,writes[0]?.runMode],['工作日提醒',plan.rule,plan.expiresAt,'chat-1','auto'])
  await increaseHour()
  assert.equal(writes.length,1,'调整时间只修改草稿')
  await act(async()=>document.querySelector<HTMLButtonElement>('.schedule-primary')!.click())
  assert.equal(writes[1]?.rule,'cron:0 10 * * 1-5');assert.equal(writes[1]?.clock,'10:00')
  await render('complex',{rule:'cron:*/15 9-17 * * 1-5'});assert.equal(document.querySelector<HTMLInputElement>('[aria-label="schedule.cronRule"]')?.value,'*/15 9-17 * * 1-5');await act(async()=>document.querySelector<HTMLButtonElement>('.schedule-primary')!.click());assert.equal(writes[2]?.rule,'cron:*/15 9-17 * * 1-5')
  const first = new Date('2099-11-27T09:15:17.123+08:00')
  await render('once',{rule:'once',at:first.getTime(),expiresAt:undefined})
  const saveOnce = ()=>act(async()=>document.querySelector<HTMLButtonElement>('.schedule-primary')!.click())
  assert.equal(inlineClock(),'09:15')
  const rule=document.querySelector<HTMLButtonElement>('[aria-label="schedule.rule"]')!
  assert.equal(rule.textContent,'schedule.daily'); assert.equal(rule.disabled,false)
  assert.equal(document.querySelector('#schedule-validity-value')?.textContent,'2099/11/27 – 2099/11/27')
  await saveOnce(); assert.equal(writes[3]?.at,first.getTime(),'不改时间时保留原始精度')
  await act(async()=>document.querySelector<HTMLButtonElement>('.schedule-validity-trigger')!.click())
  const dayPanel=document.querySelector('.schedule-validity-trigger')!.parentElement!
  const selected=dayPanel.querySelector<HTMLButtonElement>('[data-selected]:not([data-other])')!
  const nextDay=selected.nextElementSibling || dayPanel.querySelectorAll('section')[1]!.querySelector('[data-date]:not([data-other])')!
  const newDay=(nextDay as HTMLButtonElement).dataset.date!
  await act(async()=>(nextDay as HTMLButtonElement).click()); await act(async()=>dayPanel.querySelector<HTMLButtonElement>('.schedule-range-apply')!.click())
  await increaseHour(); await saveOnce()
  assert.deepEqual([writes[4]?.rule,writes[4]?.startDate,writes[4]?.endDate,writes[4]?.clock,writes[4]?.at],['daily',newDay,newDay,'10:15',undefined])
  await render('reopen',writes[4]!); assert.equal(inlineClock(),'10:15')
  assert.equal(document.querySelector('#schedule-validity-value')?.textContent,'2099/11/28 – 2099/11/28')
  await act(async()=>document.querySelector<HTMLButtonElement>('[aria-label="schedule.rule"]')!.click()); await dom.settle()
  const options=[...document.querySelectorAll<HTMLElement>('[role=option]')]
  assert.ok(!options.some(el=>el.textContent==='schedule.once'))
  const weekdays=options.find(el=>el.textContent==='schedule.weekdays')!
  await act(async()=>{ weekdays.dispatchEvent(new window.MouseEvent('pointerdown',{bubbles:true})); weekdays.click() })
  assert.equal(document.querySelector('[aria-label="schedule.rule"]')?.textContent,'schedule.weekdays')
})

test('复制计划只为保留的设备快照提交源修订', async t => {
  const dom = createMarkdownDom(), {createRoot} = await import('react-dom/client')
  const root = createRoot(document.body.appendChild(document.createElement('div')))
  t.after(async () => { await act(async () => root.unmount()); dom.close() })
  const saves: Record<string, unknown>[] = []
  const Editor = loadValidityEditor(async (method, args) => {
    if (method === 'save') saves.push(args)
    return Date.now() + 3600000
  })
  const copyFrom = {id:'source', revision:3}
  const plan = {id:'copy', revision:0, enabled:false, name:'副本', prompt:'整理附件', rule:'daily', clock:'09:00', zone:'UTC', effort:'default', notice:'none'}
  for (const uri of ['schedule-attachment:original', 'schedule-sample:zh/accounts']) {
    const attachments = [{name:'账号开通指南.md', uri}]
    await act(async () => root.render(createElement(Editor, {key:uri, plan:{...plan, attachments}, copyFrom, close(){}, saved(){}})))
    await act(async () => document.querySelector('form')!.requestSubmit())
    const request = saves.at(-1)!
    const spec = request.spec as Record<string, unknown>
    assert.deepEqual(spec.attachments, attachments)
    assert.equal(Object.hasOwn(spec,'copyFrom'),false)
    assert.deepEqual(request.copyFrom, uri.startsWith('schedule-attachment:') ? copyFrom : undefined)
  }
})

test('缺少模型目录时可改名并保留原计划的非默认思考档位', async t => {
  const dom = createMarkdownDom(), {createRoot} = await import('react-dom/client')
  const root = createRoot(document.body.appendChild(document.createElement('div')))
  t.after(async () => { await act(async () => root.unmount()); dom.close() })
  const writes: Record<string,unknown>[] = []
  const Editor = loadValidityEditor(async (method,params) => {
    if (method === 'save') writes.push(params.spec as Record<string,unknown>)
    return Date.now()+3600000
  })
  const plan = {id:'remote',revision:3,enabled:true,newChat:true,name:'旧标题',prompt:'执行',rule:'daily',clock:'09:00',zone:'UTC',model:'device-model',effort:'high',notice:'none'}
  await act(async () => root.render(createElement(Editor,{plan,close(){},saved(){}})))
  const title = document.querySelector<HTMLInputElement>('.schedule-task-title')!
  await act(async () => {
    Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype,'value')!.set!.call(title,'新标题')
    title.dispatchEvent(new window.Event('input',{bubbles:true}))
  })
  const save = document.querySelector<HTMLButtonElement>('footer button[type=submit]')!
  assert.equal(save.disabled,false)
  await act(async () => save.click())
  assert.deepEqual([writes[0]?.name,writes[0]?.model,writes[0]?.effort],['新标题','device-model','high'])
})
