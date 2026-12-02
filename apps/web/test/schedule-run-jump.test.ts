import assert from 'node:assert/strict'
import {test} from 'node:test'
import {act, createElement} from 'react'
import {createMarkdownDom} from './helpers/markdown-dom.ts'
import {createSourceLoader, fakeTranslation} from './helpers/load-source.ts'

test('共享会话按所选轮次定位，轮询不抢滚动，再点同一轮可重新定位', async t => {
  const dom = createMarkdownDom(), {createRoot} = await import('react-dom/client')
  const root = createRoot(document.body.appendChild(document.createElement('div')))
  t.after(async () => {await act(async () => root.unmount()); dom.close()})
  let selected = 'failed', key = 'first'
  const moves:unknown[][] = [], notices:string[] = []
  const store = {ready:true, views:{chat:{loading:true}}, revealMessage:(...args:unknown[]) => moves.push(args)}
  const loader = createSourceLoader({
    '@hugeicons/react':{}, '@hugeicons/core-free-icons':{},
    './ScheduleEditor':{}, './ScheduleRunPicker':{ScheduleRunPicker:()=>null},
    'react-router':{useNavigate:()=>()=>{}, useParams:()=>({id:'chat'}), useLocation:()=>({key,search:'?schedule=p&run='+selected})},
    'react-i18next':fakeTranslation(), 'sonner':{toast:(s:string)=>notices.push(s)},
    '@/features/sessions/store':{useSessions:(select:(s:typeof store)=>unknown)=>select(store)},
    '@/features/schedules/data':{useScheduleData:()=>({data:{plans:[],runs:['failed','completed','missing'].map(id=>({id,session:'chat',status:id,anchor:id==='missing'?'':'msg-'+id}))}})},
    '@/services/acp':{}, '@/services/host':{},
  })
  const {ScheduleRunMenu} = loader.load(loader.source('pages/SchedulesPage.tsx'))
  const render = () => act(async () => root.render(createElement(ScheduleRunMenu,{plan:'p',selected})))
  await render(); assert.equal(moves.length,0)
  store.views.chat.loading=false; await render(); await render()
  selected='completed'; key='second'; await render()
  key='repeat'; await render()
  assert.deepEqual(moves,['msg-failed','msg-completed','msg-completed'].map(id=>['chat',id,null,{byId:true}]))
  selected='missing'; key='missing'; await render(); await render()
  assert.equal(notices.length,1); assert.equal(moves.length,3)
})
