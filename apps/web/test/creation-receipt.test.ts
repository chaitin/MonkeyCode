import { test } from 'node:test'
import assert from 'node:assert/strict'
import * as React from 'react'
import { create } from 'zustand'
import type { SessionView } from '../src/features/sessions/types.ts'
import { createMarkdownDom } from './helpers/markdown-dom.ts'
import { createSourceLoader, fakeTranslation } from './helpers/load-source.ts'

test('创建回执挂在真实消息行；折叠、重开、重复分片与失败不会丢卡或误报', async t => {
  const dom = createMarkdownDom()
  const { createRoot } = await import('react-dom/client')
  const useSessions = create(() => ({views: {} as Record<string, SessionView>}))
  const Pass = ({children}: {children?: React.ReactNode}) => React.createElement(React.Fragment, null, children)
  const destinations: string[] = [], seen: string[] = []
  const loader = createSourceLoader({
    'react-i18next': fakeTranslation(), '@hugeicons/react': {HugeiconsIcon: () => null}, '@hugeicons/core-free-icons': {},
    '@monkeyai/ui/components/button': {Button:'button'}, '@monkeyai/ui/components/spinner': {Spinner: () => null},
    'use-stick-to-bottom': {StickToBottom: Object.assign(Pass, {Content: Pass}), useStickToBottomContext: () => ({scrollRef:{current:null},isAtBottom:true,scrollToBottom:async () => {},stopScroll() {}})},
    './store': {useSessions}, './useMessageFiles': {useMessageFiles: () => undefined}, './ActivityViewport': {ActivityViewport:Pass}, './ExecutionReveal': {ExecutionReveal:Pass},
    '@/shared/markdown/Markdown': {Markdown: ({text}: {text:string}) => React.createElement('p', null, text)},
    '@/shared/markdown/MarkdownFile': {MarkdownFileContext: React.createContext(null), FileReference:Pass},
    '@/entities/tool-call/server-labels': {useServerLabels: () => new Map()}, '@/entities/tool-call/ToolDetails': {ToolDetails: () => null},
    'react-router': {useLocation: () => ({pathname:'/sessions/s'}), useNavigate: () => (path:string) => destinations.push(path)},
    '@/features/settings/useSettingsDialog': {useSettingsDialog: () => ({show:(section:string) => destinations.push(section)})},
    '@/features/sessions/store': {useSessions: Object.assign((selector: Parameters<typeof useSessions>[0]) => useSessions(selector), { getState: () => ({views:{s:{projectId:'alpha'}},sessions:[]}) })},
    '@/features/projects/store': {useProjects: {getState: () => ({loaded:true,projects:[{id:'alpha'}]})}},
    '@/pages/settings/ResourceItems': {ExpertDetails: ({expert,onClose}: {expert:{id:string};onClose:()=>void}) => { seen.push(expert.id); return React.createElement('button',{onClick:onClose},'关闭资料') }},
    '@/pages/settings/sections/ServerExpertDialog': {ServerExpertDialog: () => null},
    '@/entities/image-preview/AttachmentImage': {AttachmentImage: () => null}, './SubagentStep': {SubagentStep: () => null},
  })
  const { emptyView } = loader.load(loader.source('features/sessions/transcript.ts')) as typeof import('../src/features/sessions/transcript.ts')
  const { TranscriptView } = loader.load(loader.source('features/sessions/TranscriptView.tsx')) as typeof import('../src/features/sessions/TranscriptView')
  const el = document.createElement('div'), root = createRoot(el)
  t.after(async () => { await React.act(async () => root.unmount()); dom.close() })
  const expert = {id:'expert', name:'mcp__desktop_skills__ExpertCreate', title:'创建专家', status:'completed' as const, output:JSON.stringify({status:'created',id:'ab66f96d-235b-4118-a1ef-47e01b66bfc0',name:'需求评审'})}
  const skill = {id:'skill', parentToolCallId:'batch', name:'mcp__desktop_skills__SkillCreate', title:'创建技能', status:'completed' as const, output:JSON.stringify({id:'draft:meeting-check',name:'meeting-check',description:'核对会议待办',revision:'7',source:'工作区草稿'})}
  const msg = (id:string, calls:string[], folded:boolean) => ({id,role:'assistant' as const,at:3, endedAt:4, ...(folded ? {deferredSteps:1} : {}), parts:[...calls.map(toolCallId => ({type:'tool_call' as const, toolCallId})),{type:'text' as const,text:'已创建'}]})
  const render = async (toolCalls:SessionView['toolCalls'], folded = false) => {
    const view = {...emptyView('s','/w'), messages:[msg('a',['expert'],folded),msg('b',['batch','skill','skill'],folded)],toolCalls}
    await React.act(async () => { useSessions.setState({views:{s:view}}); root.render(React.createElement(TranscriptView,{view,onOpenFile() {}})) })
  }
  const cards = () => [...el.querySelectorAll<HTMLElement>('[data-creation-receipt]')]
  const batch = {id:'batch', title:'批量执行',name:'ExecuteCode',status:'completed' as const}
  await render({batch,expert:{...expert,status:'in_progress'},skill:{...skill,status:'failed'}})
  assert.equal(cards().length,0,'模型正文、运行中和失败都不是成功回执')
  await render({batch,expert,skill})
  assert.deepEqual(cards().map(c=>[c.dataset.creationReceipt,c.closest('[data-message-id]')?.getAttribute('data-message-id')]),[['expert','a'],['skill','b']])
  assert.match(cards()[0]!.textContent!,/需求评审/); assert.match(cards()[1]!.textContent!,/核对会议待办/)
  assert.ok(cards().every(c=>!c.closest('.completed-reply-history')))
  const checkExpertActions = async (id: string) => {
    const before = destinations.length
    const buttons = [...cards()[0]!.querySelectorAll('button')]
    assert.deepEqual(buttons.map(b => b.textContent), ['session.viewCreatedExpert', 'session.useCreatedExpert'])
    await React.act(async () => buttons[0]!.click())
    assert.equal(seen.at(-1), id); assert.equal(destinations.length, before)
    await React.act(async () => [...cards()[0]!.querySelectorAll('button')].find(b => b.textContent === '关闭资料')!.click())
    await React.act(async () => buttons[1]!.click()); assert.equal(destinations.length, before + 1)
    const [path, search] = destinations[before]!.split('?'); const params = new URLSearchParams(search)
    assert.equal(path, '/projects/alpha'); assert.equal(params.get('expert'), id); assert.ok(params.get('draft'))
  }
  await checkExpertActions('ab66f96d-235b-4118-a1ef-47e01b66bfc0')
  await render({expert:{...expert,name:'mcp__desktop_skills__ExpertGet',output:JSON.stringify({id:'design-expert',name:'设计专家',read_only:true})}}, true)
  await checkExpertActions('design-expert')
  await React.act(async () => root.render(null))
  await render({batch,expert:{...expert,deferredDetail:true},skill:{...skill,deferredDetail:true}},true)
  assert.equal(cards().length,2,'历史首屏无需展开工具详情')
  await render({batch,expert:{...expert,output:'取消'},skill:{...skill,name:'mcp__other__SkillCreate'}})
  assert.equal(cards().length,0,'无真实回执和同名外部工具都不出卡')
})
