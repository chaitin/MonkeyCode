/**
 * [INPUT]: 依赖真实专家标识组件、JSDOM、设置仓库与翻译替身。
 * [OUTPUT]: 验证通用助理不显示标识，选中专家后显示名称与说明，新对话可改回通用助理，已有会话以资源状态为准且只读。
 * [POS]: composer 专家标识的回归；专家选择面板本身由能力菜单测试覆盖。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { act, createElement } from 'react'
import { createMarkdownDom } from './helpers/markdown-dom.ts'
import { createSourceLoader, fakeTranslation } from './helpers/load-source.ts'

const writer = { id: 'writer', name: 'Writer', description: 'Drafts long-form copy', skills: [] }
const analyst = { id: 'analyst', name: 'Analyst', description: '', skills: [] }

test('the composer marks the chosen expert, clears back to the general assistant, and stays read-only in a session', async t => {
  const dom = createMarkdownDom()
  const { createRoot } = await import('react-dom/client')
  const state = { config: { expertSummaries: [writer, analyst] }, sessionResources: {} as Record<string, unknown> }
  const loader = createSourceLoader({
    'react-i18next': fakeTranslation(),
    '@hugeicons/react': { HugeiconsIcon: () => null },
    '@hugeicons/core-free-icons': {},
    '@/features/settings/store': { useSettings: (select: (s: typeof state) => unknown) => select(state) },
  })
  const { ExpertChip } = loader.load(loader.source('widgets/capabilities/ExpertChip.tsx'))
  const container = document.createElement('div')
  document.body.append(container)
  const root = createRoot(container)
  t.after(async () => { await act(async () => root.unmount()); dom.close() })
  const render = (props: Record<string, unknown>) => act(async () => root.render(createElement(ExpertChip, props)))
  const chip = () => container.querySelector<HTMLElement>('.composer-expert')
  const clear = () => container.querySelector<HTMLButtonElement>('.composer-expert-clear')

  await render({ expertId: '', onClear() {} })
  assert.equal(chip(), null, 'the general assistant needs no marker')
  await render({ expertId: 'missing', onClear() {} })
  assert.equal(chip(), null, 'an expert outside the catalog is not guessed from its id')

  const cleared: string[] = []
  await render({ expertId: 'writer', onClear: () => cleared.push('general') })
  assert.equal(chip()!.querySelector('.composer-expert-name')!.textContent, 'Writer')
  assert.match(chip()!.textContent!, /capabilities\.experts\.currentRole name=Writer/, 'screen readers hear which role is active')
  assert.equal(chip()!.title, 'capabilities.experts.currentRole name=Writer\nDrafts long-form copy')
  assert.equal(clear()!.getAttribute('aria-label'), 'capabilities.experts.useGeneral')
  await act(async () => clear()!.click())
  assert.deepEqual(cleared, ['general'])
  await render({ expertId: 'writer', disabled: true, onClear() {} })
  assert.equal(clear()!.disabled, true, 'the marker cannot change roles while the conversation is being created')

  await render({ sessionId: 's', expertId: 'analyst' })
  assert.equal(chip()!.title, 'capabilities.experts.currentRole name=Analyst')
  assert.equal(clear(), null, 'an existing conversation keeps its role')
  state.sessionResources = { s: { expert: { ...writer, name: 'Writer (session copy)' } } }
  await render({ sessionId: 's', expertId: 'analyst' })
  assert.equal(chip()!.querySelector('.composer-expert-name')!.textContent, 'Writer (session copy)', 'the session resource state wins over the catalog')
})
