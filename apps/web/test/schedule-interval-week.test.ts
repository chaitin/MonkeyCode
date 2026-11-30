/**
 * [INPUT]: 依赖工作台周历与次日跨零点的间隔计划。
 * [OUTPUT]: 验证周历按日合并计划、打开所选计划并排除手动运行。
 * [POS]: 周视图的间隔计划交互回归。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
import {test} from 'node:test'
import assert from 'node:assert/strict'
import {act, createElement as h} from 'react'
import {createMarkdownDom} from './helpers/markdown-dom.ts'
import {createSourceLoader, fakeTranslation} from './helpers/load-source.ts'

test('间隔计划按日收成一张卡，单卡和右签都直达该计划的运行记录', async t=>{
  const dom=createMarkdownDom(), {createRoot}=await import('react-dom/client')
  const root=createRoot(document.body.appendChild(document.createElement('div')))
  t.after(async()=>{await act(async ()=>root.unmount());dom.close()})
  const loader=createSourceLoader({'react-i18next':fakeTranslation(),'@/features/schedules/data':{runStatus:(r:{status:string})=>r.status},'@/shared/FileTypeIcon':{FileTypeIcon:()=>null}})
  const {WeekBoard}=loader.load(loader.source('pages/ScheduleWeek.tsx'))
  const day=new Date(2026,10,24), first=+new Date(2026,10,24,16,30), opened:unknown[]=[]
  const plan={id:'a',name:'收集情报',enabled:true,rule:'interval:5m',color:'pink'}
  const events=Array.from({length:92},(_,i)=>({plan:'a',due:first+i*300000,...(i===0?{run:{id:'finished',name:plan.name,status:'completed'}}:{})}))
  const openedPlans:string[]=[]
  const props={day,now:new Date(first+60000),plans:[plan],events:[...events].reverse(),query:'',open:(e:unknown)=>opened.push(e),openPlan:(p:{id:string})=>openedPlans.push(p.id),choose(){}}
  await act(async ()=>root.render(h(WeekBoard,props)))
  const column=document.querySelector('.sw-day[data-selected]')!
  const cards=document.querySelectorAll<HTMLButtonElement>('.sw-card-open')
  assert.equal(cards.length,2);assert.equal(column.querySelectorAll('.sw-slot').length,1)
  assert.match(cards[0]!.textContent!,/16:30/);assert.match(cards[1]!.textContent!,/00:00/)
  await act(async ()=>cards[0]!.click())
  assert.deepEqual(openedPlans,['a']);assert.deepEqual(opened,[]);assert.equal(document.querySelector('.sw-folder-panel'),null)
  await act(async ()=>root.render(h(WeekBoard,{...props,events:[events[1]]})))
  await act(async ()=>column.querySelector<HTMLButtonElement>('.sw-card-open')!.click());assert.deepEqual(openedPlans,['a','a'])
  // 即使名称相同，其他计划和手动运行也不能算进这 90 个定时安排。
  const other={...plan,id:'b',rule:'daily',color:'blue'}, manual={plan:'a',due:first+60000,run:{id:'manual',name:plan.name,status:'completed',manual:true}}
  await act(async ()=>root.render(h(WeekBoard,{...props,plans:[plan,other],events:[...events,{plan:'b',due:first},manual]})))
  assert.equal(column.querySelectorAll('.sw-index-row').length,2)
  const rows=[...column.querySelectorAll('.sw-index-row')]
  const intervalRow=rows.find(row=>row.querySelector('[data-plan-color=pink]'))!, dailyRow=rows.find(row=>row!==intervalRow)!
  await act(async ()=>intervalRow.querySelector<HTMLButtonElement>('.sw-file-tab')!.click())
  assert.deepEqual(openedPlans,['a','a','a'])
  await act(async ()=>dailyRow.querySelector<HTMLButtonElement>('.sw-list-row')!.click());assert.deepEqual(opened,[{plan:'b',due:first,runId:undefined}])
  const folder=column.querySelector<HTMLElement>('.sw-folder')!
  await act(async ()=>folder.click())
  assert.equal(folder.matches('button, [role=button], [tabindex]'),false)
  assert.equal(document.querySelector('.sw-folder-panel'),null);assert.deepEqual(openedPlans,['a','a','a'])
})
