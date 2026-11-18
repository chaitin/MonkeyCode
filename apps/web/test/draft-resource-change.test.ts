/**
 * [INPUT]: 依赖真实草稿选择 hook、React 生命周期和可延迟的凭证写入。
 * [OUTPUT]: 验证关闭菜单保留已确认选择，切换草稿或取消配置阻止迟到启用，已确认的默认凭证仍保存。
 * [POS]: 页面与菜单生命周期的边界回归；凭证写入由替身控制完成时机。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { act, createElement } from 'react'
import { createRoot } from 'react-dom/client'
import type { ResourcePreferenceChange } from '@monkeyai/protocol'
import { createSourceLoader } from './helpers/load-source.ts'
import { createMarkdownDom } from './helpers/markdown-dom.ts'

for (const action of ['close menu', 'switch draft', 'cancel setup', 'open another setup'] as const) {
  test(`pending credential confirmation respects ${action}`, async t => {
    const dom = createMarkdownDom()
    const root = createRoot(document.body.appendChild(document.createElement('div')))
    t.after(async () => { await act(async () => root.unmount()); dom.close() })
    const selected: ResourcePreferenceChange[] = [], saved: string[] = []
    let finish!: () => void
    let request: object | null = action === 'cancel setup' ? {} : null
    const state = { rememberConnectorCredential: async (_id: string, credential: string) => {
      await new Promise<void>(resolve => { finish = resolve })
      saved.push(credential)
    } }
    const loader = createSourceLoader({
      '@/features/settings/store': { useSettings: (select: (value: typeof state) => unknown) => select(state) },
      '@/features/settings/connector-setup': { useConnectorSetup: { getState: () => ({ request }) } },
    })
    const { useDraftResourceChange } = loader.load(loader.source('widgets/capabilities/useDraftResourceChange.ts')) as typeof import('../src/widgets/capabilities/useDraftResourceChange')
    let select!: (change: ResourcePreferenceChange) => Promise<void>
    function Menu({ onChange }: { onChange: typeof select }) { select = onChange; return null }
    function Page({ scope, menu }: { scope: string; menu: boolean }) {
      const change = useDraftResourceChange(scope, value => selected.push(value))
      return menu ? createElement(Menu, { onChange: change }) : null
    }
    await act(async () => root.render(createElement(Page, { scope: 'first', menu: true })))
    const choice: ResourcePreferenceChange = { kind: 'connector_credential', connectorId: 'docs', credentialId: 'work' }
    const pending = select(choice)
    await act(async () => {
      if (action === 'cancel setup') request = null
      if (action === 'open another setup') request = {}
      root.render(createElement(Page, { scope: action === 'switch draft' ? 'second' : 'first', menu: false }))
    })
    await act(async () => { finish(); await pending })
    assert.deepEqual(saved, ['work'])
    assert.deepEqual(selected, action === 'close menu' || action === 'open another setup' ? [choice] : [])
  })
}
