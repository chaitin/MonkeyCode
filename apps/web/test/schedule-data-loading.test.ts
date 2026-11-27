/**
 * [INPUT]: 使用任务数据订阅、可控请求和页面焦点事件。
 * [OUTPUT]: 验证慢读取、视图切换和写入后的刷新顺序。
 * [POS]: 计划工作台在不同设备上共用的视图数据回归。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
import assert from 'node:assert/strict'
import { test } from 'node:test'
import { act, createElement } from 'react'
import { createMarkdownDom } from './helpers/markdown-dom.ts'
import { createSourceLoader } from './helpers/load-source.ts'

test('慢读取不被轮询或获焦作废，换页和写入后不会显示旧结果', async t => {
  const dom = createMarkdownDom(), { createRoot } = await import('react-dom/client')
  const root = createRoot(document.body.appendChild(document.createElement('div')))
  t.after(async () => { await act(async () => root.unmount()); dom.close() })
  Object.defineProperty(document, 'hidden', { value: false, configurable: true })
  let poll!: () => void
  let changed!: (sessionListChanged?: boolean, fromWriter?: boolean) => void
  Object.defineProperty(window, 'setInterval', { configurable: true, value: (fn: () => void) => { poll = fn; return 1 } })
  const requests: { method: string; params: unknown; finish: (data: object[]) => void; fail: () => void }[] = []
  const request = (name: string, params: unknown) => new Promise<object[]>((finish, fail) => {
    requests.push({ method: name.split('/').at(-1)!, params, finish, fail })
  })
  const loader = createSourceLoader({ '@/services/acp': {
      clientSessionReads: { scheduleRequest: (agent: {request(method: string, params: object): Promise<unknown>}, name: string, params: object) => agent.request('_monkeyai/schedules/' + name, params) },
    connect: async () => ({ request }), supportsSchedules: () => true, onConnection: () => () => {},
    onSchedulesChanged: (listener:typeof changed) => {changed=listener;return ()=>{}},
  } })
  const { useScheduleData } = loader.load(loader.source('features/schedules/data.ts'))
  let refresh!: () => Promise<void>
  function Page({view}: {view: object}) {
    const state = useScheduleData(view)
    refresh = state.refresh
    return createElement('main', null, state.error ? '读取失败' : state.data ? JSON.stringify(state.data) : '正在读取')
  }
  const render = (view: object) => act(async () => root.render(createElement(Page, { view })))
  const methods = () => requests.map(r => r.method)
  const visible = () => document.querySelector('main')!.textContent!
  const tick = () => act(async () => { poll(); window.dispatchEvent(new window.Event('focus')); poll() })

  await render({kind:'week',start:1,end:8})
  await tick()
  assert.deepEqual(methods(), ['list','calendar'])
  await act(async () => { requests[0]!.finish([{name:'周报'}]); requests[1]!.finish([{plan:'周报'}]) })
  assert.match(visible(), /周报/)

  await render({kind:'week',start:8,end:15})
  assert.equal(visible(), '正在读取')
  assert.deepEqual(requests[3]!.params, {start:8,end:15})
  await render({kind:'history'})
  assert.deepEqual(methods().slice(4), ['runs'])
  assert.deepEqual(requests[4]!.params, {historyOnly:true})
  await act(async () => requests[4]!.finish([{name:'本次运行'}]))
  await act(async () => { requests[2]!.finish([]); requests[3]!.finish([{plan:'上周'}]) })
  assert.match(visible(), /本次运行/)
  assert.doesNotMatch(visible(), /上周/)

  await render({kind:'cards'})
  await act(async () => { changed() }) // 对话保存后的通知必须覆盖进行中的旧查询。
  await tick()
  assert.deepEqual(methods().slice(5), ['list'])
  await act(async () => requests[5]!.finish([{name:'旧名称'}]))
  assert.deepEqual(methods().slice(5), ['list','list'])
  assert.doesNotMatch(visible(), /旧名称/)
  await act(async () => requests[6]!.finish([{name:'已改名'}]))
  assert.match(visible(), /已改名/)
  assert.doesNotMatch(visible(), /旧名称/)

  await render({kind:'detail',plan:'p',exact:'r'})
  await tick()
  assert.deepEqual(methods().slice(7), ['list','runs'])
  assert.deepEqual(requests[8]!.params, {id:'p',run:'r',historyOnly:true})
  await act(async () => { requests[7]!.finish([]); requests[8]!.fail() })
  assert.equal(visible(), '读取失败')
  await act(async () => { void refresh() })
  await act(async () => { requests[9]!.finish([]); requests[10]!.finish([{id:'r'}]) })
  assert.match(visible(), /"id":"r"/)
  await tick() // 慢轮询占用 list 与 runs 两个读取名额。
  await act(async () => { changed(true, true); void refresh(); changed() })
  assert.deepEqual(methods().slice(11), ['list','runs'])
  await act(async () => requests[11]!.fail())
  assert.deepEqual(methods().slice(11), ['list','runs']) // 另一条未结束时不占用新名额。
  await act(async () => requests[12]!.finish([]))
  assert.deepEqual(methods().slice(11), ['list','runs','list','runs'])
  await act(async () => { requests[13]!.finish([]); requests[14]!.finish([{id:'latest'}]) })
  assert.match(visible(), /latest/)
  await act(async () => { changed(true,true) })
  assert.equal(requests.length,15) // 发起窗口只在回执到达后刷新任务视图。

})
