/**
 * [INPUT]: 依赖定时任务页面、React Router、DOM 测试环境和示例运行记录。
 * [OUTPUT]: 验证旧内核的页签切换、筛选保留和详情返回地址，以及独立设备提醒打开原聊天。
 * [POS]: 定时任务路由的交互回归，使用页面按钮、详情弹窗和内存路由。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
import assert from 'node:assert/strict'
import { test } from 'node:test'
import { act, createElement } from 'react'
import { createMemoryRouter, RouterProvider } from 'react-router'
import { createSourceLoader, fakeTranslation } from './helpers/load-source.ts'
import { createMarkdownDom } from './helpers/markdown-dom.ts'

test('Win7 从任务列表打开运行记录，再切回时保留原查询参数', async t => {
  const dom = createMarkdownDom()
  const { createRoot } = await import('react-dom/client')
  const root = createRoot(document.body.appendChild(document.createElement('div')))
  const size = Object.getOwnPropertyDescriptor(URLSearchParams.prototype, 'size')
  if (size) {
    assert.ok(Reflect.deleteProperty(URLSearchParams.prototype, 'size'))
    t.after(() => { Object.defineProperty(URLSearchParams.prototype, 'size', size) })
  }
  const loader = createSourceLoader({
    'react-i18next': fakeTranslation(),
    '@hugeicons/react': { HugeiconsIcon: () => null },
    '@hugeicons/core-free-icons': {},
    './ScheduleEditor': {},
    '@monkeyai/ui/components/sidebar': { useSidebar: () => ({ open: true }) },
    '@/features/sessions/store': { useSessions: (select: (state: object) => unknown) => select({ ready: true }) },
    '@/services/acp': {
      clientSessionReads: { scheduleRequest: (agent: {request(method: string, params: object): Promise<unknown>}, name: string, params: object) => agent.request('_monkeyai/schedules/' + name, params) },
      supportsSchedules: () => true, supportsScheduleCalendar: () => true,
      onConnection: () => () => {}, onSchedulesChanged: () => () => {},
      connect: async () => ({ request: async (method: string) => method === '_monkeyai/schedules/runs'
        ? [{ id: 'r', plan: 'p', name: '周报', status: 'completed', due: 1 }] : [] }),
    },
  })
  const { SchedulesPage } = loader.load(loader.source('pages/SchedulesPage.tsx'))
  const router = createMemoryRouter([{ path: '/schedules/:planId?', element: createElement(SchedulesPage) }], { initialEntries: ['/schedules'] })
  t.after(async () => {
    await act(async () => root.unmount())
    router.dispose()
    dom.close()
  })
  await act(async () => root.render(createElement(RouterProvider, { router })))
  const tab = (name: string) => {
    const button = [...document.querySelectorAll<HTMLButtonElement>('.schedule-tabs button')].find(item => item.textContent === name)
    assert.ok(button, name)
    return button
  }

  for (const search of ['', '?layout=week&day=2026-11-23&status=completed']) {
    if (search) await act(async () => { await router.navigate('/schedules/' + search) })
    const listEntry = router.state.location.key
    await act(async () => tab('schedule.taskList').click())
    assert.equal(router.state.location.key, listEntry)
    await act(async () => tab('schedule.history').click())
    assert.equal(router.state.location.search, search ? search + '&tab=runs' : '?tab=runs')
    assert.equal(tab('schedule.history').getAttribute('aria-pressed'), 'true')
    assert.match(document.querySelector('.schedule-record')?.textContent ?? '', /周报/)

    await act(async () => tab('schedule.taskList').click())
    assert.equal(router.state.location.search, search)
    assert.equal(tab('schedule.taskList').getAttribute('aria-pressed'), 'true')
    assert.equal(document.querySelector('.schedule-record'), null)
  }

  for (const [from, search] of [
    ['/schedules/?tab=runs&plan=p', '?tab=runs&plan=p'],
    ['/schedules/other?run=another', ''],
  ] as const) {
    await act(async () => { await router.navigate('/schedules/p?run=r', { state: { from } }) })
    const close = document.querySelector<HTMLButtonElement>('.schedule-detail-dialog [data-slot="dialog-close"]')
    assert.ok(close)
    await act(async () => close.click())
    assert.equal(router.state.location.pathname, '/schedules')
    assert.equal(router.state.location.search, search)
  }
})

test('云电脑打开任务页读取已有提醒，点击后进入来源聊天', async t => {
  const dom = createMarkdownDom()
  const { createRoot } = await import('react-dom/client')
  const root = createRoot(document.body.appendChild(document.createElement('div')))
  const loader = createSourceLoader({
    'react-i18next': fakeTranslation(),
    '@monkeyai/ui/components/sidebar': { useSidebar: () => ({ open: true }) },
    '@/services/acp': { connect: async () => ({}) },
    '@/services/acp/session-reads': {clientSessionReads: {readReminders: async () => ({
      items: [{id:'abcd1234', sessionId:'cloud-chat', prompt:'检查日报', rule:'once', next:1, stopped:false}], unreadable:0,
    })}},
  })
  const { SessionRemindersPage } = loader.load(loader.source('pages/SessionRemindersPage.tsx'))
  const router = createMemoryRouter([
    {path:'/schedules', element:createElement(SessionRemindersPage)}, {path:'/sessions/:id', element:createElement('div')},
  ], {initialEntries:['/schedules']})
  t.after(async () => { await act(async () => root.unmount()); router.dispose(); dom.close() })
  await act(async () => root.render(createElement(RouterProvider, {router})))
  const task = document.querySelector<HTMLButtonElement>('.schedule-name')
  assert.equal(task?.textContent, '检查日报')
  await act(async () => task!.click())
  assert.equal(router.state.location.pathname, '/sessions/cloud-chat')
})
