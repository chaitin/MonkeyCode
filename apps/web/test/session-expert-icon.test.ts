/**
 * [INPUT]: 依赖会话图标、会话与专家资源替身和 JSDOM。
 * [OUTPUT]: 验证内置头像、专家头像与首字、确认切换、旧快照隔离和未打开的会话。
 * [POS]: 侧栏专家标识回归。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { act, createElement } from 'react'
import { createMarkdownDom } from './helpers/markdown-dom.ts'
import { createSourceLoader } from './helpers/load-source.ts'

test('session icons follow confirmed experts and reuse existing avatars', async t => {
  const dom = createMarkdownDom()
  const { createRoot } = await import('react-dom/client')
  const state: any = { views: {} }
  const settings: any = { sessionResources: {} }
  const experts = [{ id: 'writer', name: 'Writer', avatar_path: '/writer.png' }, { id: 'analyst', name: 'Analyst' }]
  const loader = createSourceLoader({
    '@hugeicons/react': { HugeiconsIcon: ({ icon }: any) => createElement('span', { 'data-icon': icon }) },
    '@hugeicons/core-free-icons': { AiBeautifyIcon: 'design', BubbleChatIcon: 'coding' },
    '@/features/sessions/store': { useSessions: (select: any) => select(state) },
    '@/features/settings/store': { useSettings: (select: any) => select(settings) },
    '@/features/settings/useLocalized': { useLocalizedConfig: () => ({ expertSummaries: experts }), useLocalizedExpert: (expert: any) => expert },
    '@/features/settings/ResourceAvatar': { ResourceAvatar: ({ id, path, fallback }: any) => path || id === '' || id === 'monkeyai-design' ? createElement('img', { 'data-expert': id, src: path || (id === '' ? '/general-assistant.webp' : '/monkeyai-design.webp') }) : fallback },
  })
  const { SessionExpertIcon } = loader.load(loader.source('app/shell/SessionExpertIcon.tsx'))
  const container = document.createElement('div')
  const root = createRoot(container)
  t.after(async () => { await act(async () => root.unmount()); dom.close() })
  const render = (extra: any = {}) => act(async () => root.render(createElement(SessionExpertIcon, { session: { id: 's', ...extra } })))
  const icon = () => container.querySelector('img')?.getAttribute('data-expert')
  await render()
  assert.equal(icon(), '')
  await render({ design: {} })
  assert.equal(icon(), 'monkeyai-design', 'legacy design history keeps its icon')
  await render({ expertId: '', design: {} })
  assert.equal(icon(), '', 'the retained canvas cannot override a confirmed general expert')
  await render({ expertId: 'monkeyai-design' })
  assert.equal(icon(), 'monkeyai-design')
  await render({ expertId: 'writer' })
  assert.equal(container.querySelector('img')?.getAttribute('data-expert'), 'writer', 'unopened sessions use their listed expert')
  await render({ expertId: 'analyst' })
  assert.equal(container.textContent, 'A', 'the existing name-initial fallback is reused')
  settings.sessionResources.s = { configurationRevision: 1, expert: experts[0] }
  state.views.s = { expertId: 'monkeyai-design', configurationRevision: 2 }
  await render({ expertId: 'writer', configurationRevision: 1 })
  assert.equal(icon(), 'monkeyai-design', 'a confirmed switch beats the old resource snapshot')
  state.views.s = { expertId: '', configurationRevision: 3 }
  await render({ design: {} })
  assert.equal(icon(), '')
  state.views.s = { configurationRevision: 3 }
  await render({ design: {} })
  assert.equal(icon(), '', 'an authoritative general-expert page may omit the empty expert id')
  state.views.s = { expertId: 'writer', configurationRevision: 1 }
  await render({ expertId: 'analyst', configurationRevision: 4 })
  assert.equal(container.textContent, 'A', 'newer list identity beats a stale cached view')
  settings.sessionResources.s = { configurationRevision: 5, expert: experts[0] }
  await render({ expertId: 'analyst', configurationRevision: 4 })
  assert.equal(container.querySelector('img')?.getAttribute('data-expert'), 'writer', 'newer confirmed resources update the icon')
})
