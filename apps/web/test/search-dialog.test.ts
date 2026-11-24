/**
 * [INPUT]: 依赖搜索弹窗组件、会话分组规则与 DOM 替身。
 * [OUTPUT]: 验证默认列表、按名字和路径搜会话与项目、键盘选择与打开、无结果与超出上限的提示，以及每次打开都是空的搜索框。
 * [POS]: 宿主与界面边界的行为回归；弹窗外壳、路由与 store 由测试替身注入。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { createRequire } from 'node:module'
import * as React from 'react'
import { createMarkdownDom } from './helpers/markdown-dom.ts'
import { createSourceLoader, fakeTranslation } from './helpers/load-source.ts'
import { UI_TEST_TIMEOUT } from './helpers/timeouts.ts'

test('the search dialog lists recent sessions, finds sessions and projects by name or path, and opens the chosen one from the keyboard', { timeout: UI_TEST_TIMEOUT }, async t => {
  const dom = createMarkdownDom()
  // jsdom 没有布局，也就没有 scrollIntoView；记下滚到了哪一项
  const revealed: string[] = []
  window.HTMLElement.prototype.scrollIntoView = function () { revealed.push(this.querySelector('.search-dialog-title')?.textContent ?? '') }
  const require = createRequire(import.meta.url)
  const { createRoot } = await import('react-dom/client')
  const { create } = require('zustand')
  const start = new Date()
  start.setHours(0, 0, 0, 0)
  const at = (ms: number) => new Date(ms).toISOString()
  const today = at(Date.now()), yesterday = at(start.getTime() - 60 * 60 * 1000), older = at(start.getTime() - 30 * 24 * 60 * 60 * 1000)
  const session = (id: string, extra: Record<string, unknown> = {}) => ({ id, title: id, cwd: '/work/' + id, status: 'idle', updatedAt: today, ...extra })
  const sessions = create(() => ({
    sessions: [
      session('alpha', { projectId: 'p1' }),
      session('beta', { updatedAt: yesterday }),
      session('gamma', { updatedAt: older, cwd: '/work/zeta-repo' }),
      session('archived-alpha', { archivedAt: today }),
      session('child-alpha', { parent: { sessionId: 'alpha' } }),
      session('scratch', { title: '', isDefaultWorkspace: true, cwd: '/app/workspaces/zeta' }),
    ],
  }))
  const projects = create(() => ({ projects: [{ id: 'p1', name: 'alpine', cwd: '/work/alpine' }] }))
  const navigations: { to: string; options: unknown }[] = []
  const Pass = ({ children }: any) => React.createElement('div', null, children)
  const { load, source } = createSourceLoader({
    react: React,
    'react/jsx-runtime': require('react/jsx-runtime'),
    'react-i18next': fakeTranslation(),
    zustand: { create },
    'react-router': { useNavigate: () => (to: string, options: unknown) => { navigations.push({ to, options }) }, useLocation: () => ({ pathname: '/sessions/beta', search: '', hash: '' }) },
    '@hugeicons/react': { HugeiconsIcon: () => null },
    '@hugeicons/core-free-icons': {},
    // 弹窗外壳只保留开关：关上就整个卸载，和 Base UI 动画结束后的行为一致
    '@monkeyai/ui/components/dialog': { Dialog: ({ open, children }: any) => (open ? children : null), DialogContent: Pass, DialogTitle: Pass },
    '@monkeyai/ui/components/kbd': { Kbd: ({ children }: any) => React.createElement('kbd', null, children) },
    '@/features/sessions/store': { useSessions: sessions },
    '@/features/projects/store': { useProjects: projects },
  })
  const { useSearchDialog } = load(source('app/shell/search-dialog.ts'))
  const { SearchDialog } = load(source('app/shell/SearchDialog.tsx'))
  const container = document.createElement('div')
  document.body.append(container)
  const root = createRoot(container)
  t.after(async () => {
    await React.act(async () => root.unmount())
    dom.close()
  })
  await React.act(async () => root.render(React.createElement(SearchDialog)))

  const input = () => container.querySelector<HTMLInputElement>('input[role="combobox"]')
  const options = () => [...container.querySelectorAll<HTMLButtonElement>('[role="option"]')]
  const titles = () => options().map(option => option.querySelector('.search-dialog-title')!.textContent)
  const headings = () => [...container.querySelectorAll('.search-dialog-heading')].map(node => node.textContent)
  const selected = () => options().find(option => option.getAttribute('aria-selected') === 'true')?.querySelector('.search-dialog-title')?.textContent
  const shows = (text: string) => [...container.querySelectorAll('p')].some(node => node.textContent === text)
  const type = async (value: string) => React.act(async () => {
    Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, 'value')!.set!.call(input()!, value)
    input()!.dispatchEvent(new window.Event('input', { bubbles: true }))
  })
  const press = async (key: string, init: KeyboardEventInit = {}) => React.act(async () => { input()!.dispatchEvent(new window.KeyboardEvent('keydown', { key, bubbles: true, cancelable: true, ...init })) })
  const setOpen = async (open: boolean) => React.act(async () => useSearchDialog.getState().setOpen(open))

  assert.equal(input(), null, 'nothing is rendered while closed')
  await setOpen(true)
  // 没输入：最近的会话按和侧栏一样的时间段分组；归档的和子代理的子会话不列
  assert.deepEqual(headings(), ['nav.today', 'nav.yesterday', 'nav.older'])
  assert.deepEqual(titles(), ['alpha', 'nav.newSession', 'beta', 'gamma'], 'an untitled default-workspace session shows the fallback label')
  assert.equal(selected(), 'alpha', 'the first row starts selected')
  assert.equal(input()!.getAttribute('aria-activedescendant'), options()[0].id)

  // 输入后：项目在前，会话按名字命中；归档的也找，带标记；命中的那段标出来
  await type('ALP')
  assert.deepEqual(headings(), ['search.projects', 'nav.today'])
  assert.deepEqual(titles(), ['alpine', 'alpha', 'archived-alpha'])
  assert.equal(options()[1].querySelector('mark')!.textContent, 'alp')
  assert.equal(options()[1].querySelector('.search-dialog-meta')!.textContent, 'alpine', 'a session in a project names it')
  assert.equal(options()[2].querySelector('.search-dialog-tag')!.textContent, 'search.archived')

  // 方向键在全部结果里循环；回车打开当前那一项并关掉弹窗
  await press('ArrowUp')
  assert.equal(selected(), 'archived-alpha', 'moving up from the top wraps to the bottom')
  assert.equal(revealed.at(-1), 'archived-alpha', 'the selected row is scrolled into view')
  await press('ArrowDown')
  await press('ArrowDown')
  assert.equal(selected(), 'alpha')
  // 输入法候选窗口开着时的回车属于候选窗口
  await press('Enter', { isComposing: true })
  assert.deepEqual(navigations, [])
  await press('Enter')
  assert.deepEqual(navigations, [{ to: '/sessions/alpha', options: { flushSync: true, replace: false, state: { reopenTaskTab: 'alpha' } } }])
  assert.equal(useSearchDialog.getState().open, false)
  assert.equal(input(), null)

  // 每次打开都是空的搜索框；路径命中的会话把目录名摆出来，默认工作区的路径是应用自己建的目录，不拿来匹配
  await setOpen(true)
  assert.equal(input()!.value, '')
  await type('zeta')
  assert.deepEqual(titles(), ['gamma'])
  assert.equal(options()[0].querySelector('.search-dialog-meta')!.textContent, 'zeta-repo')
  // 鼠标移到哪一项就选哪一项，点击打开；项目打开的是项目页
  await type('alpine')
  await React.act(async () => { options()[0].dispatchEvent(new window.MouseEvent('mousemove', { bubbles: true })) })
  await React.act(async () => { options()[0].dispatchEvent(new window.MouseEvent('click', { bubbles: true })) })
  assert.deepEqual(navigations.at(-1), { to: '/projects/p1', options: { flushSync: true, replace: false, state: null } })

  await setOpen(true)
  await type('nothing here')
  assert.ok(shows('search.noMatch'))
  assert.equal(input()!.getAttribute('aria-activedescendant'), null)
  await press('Enter')
  assert.equal(navigations.length, 2, 'Enter does nothing without a result')

  // 太多就只列前 50 个，提示继续输入
  await React.act(async () => sessions.setState({ sessions: Array.from({ length: 55 }, (_, index) => session('many-' + index)) }))
  await type('many')
  assert.equal(options().length, 50)
  assert.ok(shows('search.more count=5'))
})
