import { test } from 'node:test'
import assert from 'node:assert/strict'
import * as React from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { createMarkdownDom } from './helpers/markdown-dom.ts'
import { createSourceLoader, fakeTranslation } from './helpers/load-source.ts'

test('会话只为真实回执展示查看按钮，原地查看最新任务', async t => {
  const dom = createMarkdownDom()
  const {createRoot} = await import('react-dom/client')
  const el = document.createElement('div'), root = createRoot(el)
  document.body.append(el)
  t.after(async () => { await React.act(async () => root.unmount()); dom.close() })
  const id = 'ab66f96d-235b-4118-a1ef-47e01b66bfc0'
  const loader = createSourceLoader({
    '@/pages/settings/SkillDetails': { SkillDetails: () => null },
    '@hugeicons/react': { HugeiconsIcon: () => null }, '@hugeicons/core-free-icons': {},
    '@/pages/SchedulesPage': {SchedulesPage: ({chatDetail}: {chatDetail:{id:string; close:()=>void}}) => {
      assert.equal(chatDetail.id, id)
      return React.createElement('div', {role:'dialog'}, '计划详情', React.createElement('button', {onClick: chatDetail.close}, '关闭'))
    }},
    'react-i18next': fakeTranslation(), './CreatedExpertActions': {},
    '@/entities/tool-call/output': {}, '@/features/settings/useSettingsDialog': {},
    '@/features/settings/store': { useSettings: () => undefined }, '@/features/settings/ResourceAvatar': {},
    '@/features/settings/ExpertAvatarFallback': {}, '@/shared/markdown/MarkdownFile': { MarkdownFileContext: React.createContext(null) },
  })
  const { CreatedResourceCard } = loader.load(loader.source('app/shell/CreatedResourceCard.tsx'))
  const { isCreationCall } = loader.load(loader.source('features/sessions/CreatedResourceCard.tsx'))
  const call = { id: 'tool', status: 'completed', name: 'mcp__desktop_schedules__CronCreate', output: JSON.stringify({id, name:'早餐提醒', rule:'daily', clock:'08:00', zone:'Asia/Shanghai'}) }
  const card = (output: string) => React.createElement(CreatedResourceCard, {call: {...call, output}, sessionId:'s'})
  const render = (output: string) => renderToStaticMarkup(card(output))
  assert.ok(isCreationCall(call))
  await React.act(async () => root.render(card(call.output)))
  assert.equal(el.querySelector('a'), null)
  await React.act(async () => el.querySelector('button')!.click())
  assert.match(document.querySelector('[role="dialog"]')!.textContent!, /计划详情/)
  await React.act(async () => document.querySelector<HTMLButtonElement>('[role="dialog"] button')!.click())
  assert.equal(document.querySelector('[role="dialog"]'), null)
  assert.match(render(call.output), /早餐提醒/)
  assert.match(render(call.output), /08:00|8:00/)
  const day = { ...JSON.parse(call.output), startDate:'2026-12-02', endDate:'2026-12-02', clock:'09:00' }
  const repeated = render(JSON.stringify({...day, rule:'interval:30m', enabled:false}))
  assert.match(repeated, /schedule.intervalEvery.*30/)
  assert.match(repeated, /schedule.dayFrom.*12月2日.*9:00/)
  assert.doesNotMatch(repeated, /schedule.once/)
  assert.match(repeated, /schedule.pausedAtCreation/)
  const once = render(JSON.stringify({...day, enabled:true}))
  assert.match(once, /schedule.once/)
  assert.doesNotMatch(once, /schedule.pausedAtCreation/)
  assert.equal(render('{}'), '')
  assert.ok(!isCreationCall({...call, status:'failed'}))
  assert.ok(!isCreationCall({...call, name:'mcp__other__CronCreate'}))
})
