import { test } from 'node:test'
import assert from 'node:assert/strict'
import { createRequire } from 'node:module'
import * as React from 'react'
import { createMarkdownDom } from './helpers/markdown-dom.ts'
import { createSourceLoader, fakeTranslation } from './helpers/load-source.ts'

// 外观分区里的 Linux Wayland 入口：只在 AppImage + Wayland 且 .desktop 缺失时出现，创建成功后自己收起来。

function createLoader(host: Record<string, unknown>) {
  const { createRoot } = createRequire(import.meta.url)('react-dom/client')
  const loader = createSourceLoader({
    'react-i18next': fakeTranslation(),
    '@/services/host': { host },
    sonner: { toast: { error: () => {}, success: () => {} } },
    '@monkeyai/ui/components/button': { Button: ({ children, onClick, disabled }: { children: React.ReactNode; onClick?: () => void; disabled?: boolean }) => React.createElement('button', { onClick, disabled }, children) },
    '@monkeyai/ui/components/spinner': { Spinner: () => React.createElement('span', null, '…') },
  })
  const { LinuxDesktopEntrySection } = loader.load(loader.source('pages/settings/sections/LinuxDesktopEntrySection.tsx'))
  return { createRoot, LinuxDesktopEntrySection }
}

test('linux desktop entry option only shows while the AppImage misses it', async (t) => {
  const dom = createMarkdownDom()
  const roots: { unmount: () => void }[] = []
  t.after(async () => {
    for (const root of roots) await React.act(async () => root.unmount())
    dom.close()
  })

  // 每次挂载都用一份新的宿主状态；三个场景共用同一个 jsdom
  const mount = async (applicable: boolean, installed: boolean, current: boolean) => {
    const created: boolean[] = []
    let status = { applicable, installed, current, path: '/home/u/.local/share/applications/monkeyai.desktop' }
    const { createRoot, LinuxDesktopEntrySection } = createLoader({
      getLinuxDesktopEntry: async () => status,
      createLinuxDesktopEntry: async () => {
        created.push(true)
        status = { ...status, installed: true, current: true }
        return status
      },
    })
    const container = document.createElement('div')
    document.body.append(container)
    const root = createRoot(container)
    roots.push(root)
    await React.act(async () => root.render(React.createElement(LinuxDesktopEntrySection)))
    await React.act(async () => { await Promise.resolve() })
    return { container, created, settle: async () => { await React.act(async () => { await Promise.resolve() }) } }
  }

  const hidden = await mount(false, false, false)
  assert.equal(hidden.container.textContent, '', '其它平台不占版面')

  const installed = await mount(true, true, true)
  assert.equal(installed.container.textContent, '', '入口指向当前 AppImage 就不再提示')

  const missing = await mount(true, false, false)
  assert.match(missing.container.textContent ?? '', /settings\.appearance\.linuxDesktopEntry\.title/)
  assert.match(missing.container.textContent ?? '', /settings\.appearance\.linuxDesktopEntry\.hint/)
  let button = missing.container.querySelector('button')!
  assert.match(button.textContent ?? '', /settings\.appearance\.linuxDesktopEntry\.action/)

  await React.act(async () => button.click())
  await missing.settle()
  assert.deepEqual(missing.created, [true])
  assert.equal(missing.container.textContent, '', '创建成功后选项自己消失')

  // 入口还指着旧的 AppImage：文案换成更新，执行完同样消失
  const stale = await mount(true, true, false)
  assert.match(stale.container.textContent ?? '', /settings\.appearance\.linuxDesktopEntry\.updateHint/)
  assert.doesNotMatch(stale.container.textContent ?? '', /linuxDesktopEntry\.hint$/)
  button = stale.container.querySelector('button')!
  assert.match(button.textContent ?? '', /settings\.appearance\.linuxDesktopEntry\.update/)
  await React.act(async () => button.click())
  await stale.settle()
  assert.deepEqual(stale.created, [true])
  assert.equal(stale.container.textContent, '', '更新成功后选项自己消失')
})
