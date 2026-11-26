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
  let changed!: () => void
  Object.defineProperty(window, 'setInterval', { configurable: true, value: (fn: () => void) => { poll = fn; return 1 } })
  const requests: { method: string; params: unknown; finish: (data: object[]) => void; fail: () => void }[] = []
  const request = (name: string, params: unknown) => new Promise<object[]>((finish, fail) => {
    requests.push({ method: name.split('/').at(-1)!, params, finish, fail })
  })
  const loader = createSourceLoader({ '@/services/acp': {
    connect: async () => ({ request }), supportsSchedules: () => true, onConnection: () => () => {},
    onSchedulesChanged: (listener:()=>void) => {changed=listener;return ()=>{}},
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
  assert.deepEqual(methods().slice(5), ['list','list'])
  await act(async () => requests[6]!.finish([{name:'已改名'}]))
  await act(async () => requests[5]!.finish([{name:'旧名称'}]))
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
})
