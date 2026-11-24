/**
 * [INPUT]: 依赖真实设置路由 hook、React Router 与应用设置宿主替身。
 * [OUTPUT]: 验证设备配置就地打开、切换分区、后退及关闭保留草稿，应用专属入口仍委托宿主。
 * [POS]: 设备工作台与应用级设置的导航回归。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
import { after, test } from 'node:test'
import assert from 'node:assert/strict'
import * as React from 'react'
import * as Router from 'react-router'
import { createMarkdownDom } from './helpers/markdown-dom.ts'
import { createSourceLoader } from './helpers/load-source.ts'

const dom = createMarkdownDom()
const { createRoot } = await import('react-dom/client')
after(() => dom.close())

async function fixture(t: import('node:test').TestContext, remote: boolean, entry = '/sessions/current') {
  const calls: string[] = [], errors: unknown[] = []
  const host = { platform: 'darwin', applicationSettings: { open: async (section: string) => { calls.push(section) }, closed: async () => { calls.push('closed') } } }
  const loader = createSourceLoader({
    'react-router': Router,
    '@hugeicons/core-free-icons': {},
    '@/services/host': { host, windowTarget: () => ({ transport: remote ? 'relay' : 'local' }) },
    '@/shared/notify-error': { notifyError: (error: unknown) => errors.push(error) },
  })
  const { useSettingsDialog } = loader.load(loader.source('features/settings/useSettingsDialog.ts')) as typeof import('../src/features/settings/useSettingsDialog')
  function View() {
    const { show, close } = useSettingsDialog(), location = Router.useLocation(), navigate = Router.useNavigate()
    const [draft, setDraft] = React.useState('unsent message')
    return React.createElement('div', null,
      React.createElement('output', null, location.pathname + location.search),
      React.createElement('input', { value: draft, onChange: (event: React.ChangeEvent<HTMLInputElement>) => setDraft(event.currentTarget.value) }),
      React.createElement('button', { id: 'open', onClick: () => show('skills') }, 'Open settings'),
      React.createElement('button', { id: 'gear', onClick: () => show() }, 'Settings'),
      React.createElement('button', { id: 'devices', onClick: () => show('devices') }, 'Manage devices'),
      React.createElement('button', { id: 'back', onClick: () => void navigate(-1) }, 'Back'),
      React.createElement('button', { id: 'close', onClick: close }, 'Close settings'),
    )
  }
  const node = document.createElement('div'); document.body.append(node)
  const root = createRoot(node)
  await React.act(async () => { root.render(React.createElement(Router.MemoryRouter, { initialEntries: ['/previous', entry] }, React.createElement(View))) })
  t.after(async () => { await React.act(async () => root.unmount()); node.remove() })
  const click = async (id: string) => { await React.act(async () => { node.querySelector<HTMLButtonElement>('#' + id)!.click() }) }
  return { node, calls, errors, click }
}

test('device settings open on the current conversation and back restores its draft after switching sections', async t => {
  const f = await fixture(t, true), input = f.node.querySelector('input')
  await f.click('gear')
  assert.equal(f.node.querySelector('output')?.textContent, '/sessions/current?settings=models')
  await f.click('open')
  assert.equal(f.node.querySelector('output')?.textContent, '/sessions/current?settings=skills')
  await f.click('back')
  assert.equal(f.node.querySelector('output')?.textContent, '/sessions/current')
  await f.click('open')
  await f.click('close')
  assert.deepEqual(f.calls, [])
  assert.equal(f.node.querySelector('output')?.textContent, '/sessions/current')
  assert.equal(f.node.querySelector('input'), input)
  assert.equal(input?.value, 'unsent message')
  await f.click('back')
  assert.equal(f.node.querySelector('output')?.textContent, '/previous')
  assert.deepEqual(f.errors, [])
})

test('直接进入设置深链时，关闭只移除设置参数', async t => {
  const f = await fixture(t, true, '/sessions/current?project=one&settings=goals')
  await f.click('open')
  await f.click('close')
  assert.equal(f.node.querySelector('output')?.textContent, '/sessions/current?project=one')
  await f.click('back')
  assert.equal(f.node.querySelector('output')?.textContent, '/previous')
})

test('device directory management still opens the application window', async t => {
  const f = await fixture(t, true)
  await f.click('devices')
  assert.deepEqual(f.calls, ['devices'])
  assert.equal(f.node.querySelector('output')?.textContent, '/sessions/current')
})

test('application settings return to their original route without unmounting the draft', async t => {
  const f = await fixture(t, false), input = f.node.querySelector('input')
  await f.click('open')
  assert.equal(f.node.querySelector('output')?.textContent, '/sessions/current?settings=skills')
  assert.deepEqual(f.calls, [])
  await f.click('close')
  assert.deepEqual(f.calls, [])
  assert.equal(f.node.querySelector('output')?.textContent, '/sessions/current')
  assert.equal(f.node.querySelector('input'), input)
})
