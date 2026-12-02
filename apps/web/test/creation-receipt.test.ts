import { test } from 'node:test'
import assert from 'node:assert/strict'
import * as React from 'react'
import { create } from 'zustand'
import type { SessionView } from '../src/features/sessions/types.ts'
import { createMarkdownDom } from './helpers/markdown-dom.ts'
import { createSourceLoader, fakeTranslation } from './helpers/load-source.ts'

test('聊天卡片直接打开设置的专家编辑页；非本人或无写入权限时只读', async t => {
  const dom = createMarkdownDom()
  const { createRoot } = await import('react-dom/client')
  const el = document.createElement('div'), root = createRoot(el)
  t.after(async () => { await React.act(async () => root.unmount()); dom.close() })
  let owner = 'me', relay = false, writes = false
  const loader = createSourceLoader({
    'react-i18next': fakeTranslation(), '@monkeyai/ui/components/button': { Button: 'button' },
    '@/app/shell/useNewSession': { useNewSession: () => () => {} },
    '@/entities/account/store': { useAuth: (select: Function) => select({ account: { user: { id: 'me' } } }) },
    '@/services/host': { windowTarget: () => relay ? { transport: 'relay' } : undefined },
    '@/features/settings/store': { useSettings: (select: Function) => select({ config: { accountResourceWrites: writes,
      server: { experts: [{ id: 'reviewer', ownership_type: 'user', user: { id: owner } }] } } }) },
    '@/pages/settings/sections/ServerExpertDialog': { ServerExpertDialog: ({id, onClose}: {id: string; onClose(): void}) => React.createElement('button', { role: 'dialog', onClick: onClose }, '编辑 ' + id) },
    '@/pages/settings/ResourceItems': { ExpertDetails: ({expert, onClose}: {expert: {id: string}; onClose(): void}) => React.createElement('button', { role: 'dialog', onClick: onClose }, '只读 ' + expert.id) },
  })
  const { CreatedExpertActions } = loader.load(loader.source('app/shell/CreatedExpertActions.tsx'))
  async function check(expected: string) {
    await React.act(async () => root.render(React.createElement(CreatedExpertActions, { id: 'reviewer', name: '评审', description: '', builtin: false })))
    await React.act(async () => el.querySelector('button')!.click())
    const dialog = el.querySelector<HTMLElement>('[role="dialog"]')!
    assert.equal(dialog.textContent, expected + ' reviewer')
    await React.act(async () => dialog.click())
  }
  await check('编辑')
  relay = true; await check('只读')
  writes = true; await check('编辑')
  owner = 'other'; await check('只读')
})

test('创建回执挂在真实消息行；折叠、重开、重复分片与失败不会丢卡或误报', async t => {
  const dom = createMarkdownDom()
  const { createRoot } = await import('react-dom/client')
  const useSessions = create(() => ({views: {} as Record<string, SessionView>}))
  const Pass = ({children}: {children?: React.ReactNode}) => React.createElement(React.Fragment, null, children)
  const destinations: string[] = [], seen: {id: string; builtin: boolean}[] = []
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
    './ResourceEditor': {ResourceDetailsDialog: ({children,onClose}: {children:React.ReactNode;onClose:()=>void}) => React.createElement('div', {role:'dialog'}, children, React.createElement('button',{onClick:onClose},'关闭资料'))},
    '@/pages/settings/sections/ServerExpertDialog': {ServerExpertDialog: () => null},
    '@/entities/image-preview/AttachmentImage': {AttachmentImage: () => null}, './SubagentStep': {SubagentStep: () => null},
  })
  const { useSettings } = loader.load(loader.source('features/settings/store.ts')) as typeof import('../src/features/settings/store')
  useSettings.setState({getExpertDetails: async (id, builtin = false) => {
    seen.push({id, builtin})
    return {expert_id:id, version:'1', available:true, prompt:'角色说明：' + id, connectors:[], issues:[],
      rules:[{id:'canvas-contract', name:'画布规则', content:'保留原图', required:true}],
      skills:[{id:'poster-design', name:'分层海报设计', description:'创建分层海报'}]}
  }})
  const { emptyView } = loader.load(loader.source('features/sessions/transcript.ts')) as typeof import('../src/features/sessions/transcript.ts')
  const { TranscriptView } = loader.load(loader.source('features/sessions/TranscriptView.tsx')) as typeof import('../src/features/sessions/TranscriptView')
  const { CreationReceiptRenderer } = loader.load(loader.source('features/sessions/CreatedResourceCard.tsx')) as typeof import('../src/features/sessions/CreatedResourceCard')
  const { CreatedResourceCard } = loader.load(loader.source('app/shell/CreatedResourceCard.tsx')) as typeof import('../src/app/shell/CreatedResourceCard')
  const el = document.createElement('div'), root = createRoot(el)
  t.after(async () => { await React.act(async () => root.unmount()); dom.close() })
  const expert = {id:'expert', name:'mcp__desktop_skills__ExpertCreate', title:'创建专家', status:'completed' as const, output:JSON.stringify({status:'created',id:'ab66f96d-235b-4118-a1ef-47e01b66bfc0',name:'需求评审'})}
  const skill = {id:'skill', parentToolCallId:'batch', name:'mcp__desktop_skills__SkillCreate', title:'创建技能', status:'completed' as const, output:JSON.stringify({id:'draft:meeting-check',name:'meeting-check',description:'核对会议待办',revision:'7',source:'工作区草稿'})}
  const msg = (id:string, calls:string[], folded:boolean) => ({id,role:'assistant' as const,at:3, endedAt:4, ...(folded ? {deferredSteps:1} : {}), parts:[...calls.map(toolCallId => ({type:'tool_call' as const, toolCallId})),{type:'text' as const,text:'已创建'}]})
  const render = async (toolCalls:SessionView['toolCalls'], folded = false) => {
    const view = {...emptyView('s','/w'), messages:[msg('a',['expert'],folded),msg('b',['batch','skill','skill'],folded)],toolCalls}
    await React.act(async () => { useSessions.setState({views:{s:view}}); root.render(React.createElement(CreationReceiptRenderer.Provider,{value:CreatedResourceCard},React.createElement(TranscriptView,{view,onOpenFile() {}}))) })
  }
  const cards = () => [...el.querySelectorAll<HTMLElement>('[data-creation-receipt]')]
  const batch = {id:'batch', title:'批量执行',name:'ExecuteCode',status:'completed' as const}
  await render({batch,expert:{...expert,status:'in_progress'},skill:{...skill,status:'failed'}})
  assert.equal(cards().length,0,'模型正文、运行中和失败都不是成功回执')
  await render({batch,expert,skill})
  assert.deepEqual(cards().map(c=>[c.dataset.creationReceipt,c.closest('[data-message-id]')?.getAttribute('data-message-id')]),[['expert','a']])
  assert.match(cards()[0]!.textContent!,/需求评审/)
  assert.ok(cards().every(c=>!c.closest('.completed-reply-history')))
  const checkExpertActions = async (id: string, builtin = false) => {
    const before = destinations.length
    const buttons = [...cards()[0]!.querySelectorAll('button')]
    assert.deepEqual(buttons.map(b => b.textContent), ['session.viewCreatedExpert', 'session.useCreatedExpert'])
    await React.act(async () => buttons[0]!.click())
    assert.deepEqual(seen.at(-1), {id, builtin}); assert.equal(destinations.length, before)
    const dialog = cards()[0]!.querySelector('[role="dialog"]')!
    assert.equal(dialog.querySelector('[data-expert-prompt]')?.textContent, '角色说明：' + id)
    for (const [label, selector, content] of [['settings.sections.skills', '[data-expert-skills]', '分层海报设计'], ['settings.sections.rules', '[data-expert-rules]', '保留原图']] as const) {
      const tab = [...dialog.querySelectorAll<HTMLElement>('[role="tab"]')].find(node => node.textContent?.startsWith(label))!
      await React.act(async () => tab.click())
      assert.equal(tab.getAttribute('aria-selected'), 'true'); assert.ok(dialog.querySelector(selector)?.textContent?.includes(content))
    }
    await React.act(async () => [...cards()[0]!.querySelectorAll('button')].find(b => b.textContent === '关闭资料')!.click())
    await React.act(async () => buttons[1]!.click()); assert.equal(destinations.length, before + 1)
    const [path, search] = destinations[before]!.split('?'); const params = new URLSearchParams(search)
    assert.equal(path, '/projects/alpha'); assert.equal(params.get('expert'), id); assert.ok(params.get('draft'))
  }
  await checkExpertActions('ab66f96d-235b-4118-a1ef-47e01b66bfc0')
  await render({expert:{...expert,name:'mcp__desktop_skills__ExpertGet',output:JSON.stringify({id:'monkeyai-design',name:'设计专家',read_only:true,builtin:true})}}, true)
  await checkExpertActions('monkeyai-design', true)
  await React.act(async () => root.render(null))
  await render({batch,expert:{...expert,deferredDetail:true},skill:{...skill,deferredDetail:true}},true)
  assert.equal(cards().length,1,'历史首屏不恢复技能草稿卡')
  const installed = {...skill, output:JSON.stringify({id:'account:ab66f96d-235b-4118-a1ef-47e01b66bfc0',name:'create-desktop-pet',status:'installed'})}
  await render({batch,skill:installed},true)
  assert.deepEqual(cards().map(c=>[c.dataset.creationReceipt,c.closest('[data-message-id]')?.getAttribute('data-message-id')]),[['skill','b']])
  assert.match(cards()[0]!.textContent!,/create-desktop-pet/)
  await React.act(async () => cards()[0]!.querySelector('button')!.click())
  assert.ok(el.querySelector('[role="dialog"]'),'在聊天中打开技能详情')
  assert.ok(!destinations.includes('skills'),'不跳转到设置列表')
  await render({batch,skill:{...installed,output:installed.output.replace('installed','pending_approval')}})
  assert.equal(cards().length,0,'待审核不能展示已安装卡片')
  await render({batch,expert:{...expert,output:'取消'},skill:{...skill,name:'mcp__other__SkillCreate'}})
  assert.equal(cards().length,0,'无真实回执和同名外部工具都不出卡')
})
