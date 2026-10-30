/**
 * [INPUT]: 依赖真实专家标识组件、共享 Tooltip、JSDOM、设置仓库与翻译替身。
 * [OUTPUT]: 验证可切换角色常驻、旧资源不能覆盖新身份和禁用门禁；验证只读通用助理不显示标识，选中专家后名称与说明在悬停浮层里且键盘可达，新对话可改回通用助理，已有会话以资源状态为准且只读。
 * [POS]: composer 专家标识的回归；专家选择面板本身由能力菜单测试覆盖。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { createRequire } from 'node:module'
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
  const { TooltipProvider } = loader.load(createRequire(import.meta.url).resolve('@monkeyai/ui/components/tooltip'))
  const container = document.createElement('div')
  document.body.append(container)
  const root = createRoot(container)
  t.after(async () => { await act(async () => root.unmount()); dom.close() })
  const render = (props: Record<string, unknown>) => act(async () => root.render(createElement(TooltipProvider, null, createElement(ExpertChip, props))))
  const chip = () => container.querySelector<HTMLElement>('.composer-expert')
  const clear = () => container.querySelector<HTMLButtonElement>('.composer-expert-clear')
  // 浮层跟工具栏其它入口一样：键盘聚焦到胶囊（或里面的清除键）就打开
  const tooltipAfterFocus = async (target: HTMLElement) => {
    await act(async () => {
      document.dispatchEvent(new window.KeyboardEvent('keydown', { key: 'Tab', bubbles: true }))
      target.focus()
      await new Promise(resolve => setTimeout(resolve, 0))
    })
    await dom.settle()
    return document.querySelector('[data-slot="tooltip-content"][data-open]')?.textContent ?? ''
  }

  await render({ expertId: '', onClear() {} })
  assert.equal(chip(), null, 'the general assistant needs no marker')
  await render({ expertId: 'missing', onClear() {} })
  assert.equal(chip(), null, 'an expert outside the catalog is not guessed from its id')

  const cleared: string[] = []
  await render({ expertId: 'writer', onClear: () => cleared.push('general') })
  assert.equal(chip()!.querySelector('.composer-expert-name')!.textContent, 'Writer')
  assert.match(chip()!.textContent!, /capabilities\.experts\.currentRole name=Writer/, 'screen readers hear which role is active')
  assert.equal(chip()!.title, '', 'no native title: the custom tooltip carries the role and description')
  assert.equal(clear()!.getAttribute('aria-label'), 'capabilities.experts.useGeneral')
  const hint = await tooltipAfterFocus(clear()!)
  assert.match(hint, /capabilities\.experts\.currentRole name=Writer/, 'the tooltip names the role')
  assert.match(hint, /Drafts long-form copy/, 'the tooltip carries the description')
  assert.match(hint, /capabilities\.experts\.clearHint/, 'a new conversation is told how to switch back')
  await act(async () => clear()!.click())
  assert.deepEqual(cleared, ['general'])
  await render({ expertId: 'writer', disabled: true, onClear() {} })
  assert.equal(clear()!.disabled, true, 'the marker cannot change roles while the conversation is being created')

  // 新对话和已有会话是两个页面，胶囊会先卸载再重建；直接换 props 会让清除键在聚焦状态下消失，不是真实路径
  await render({ expertId: '' })
  assert.equal(chip(), null)
  await render({ sessionId: 's', expertId: 'analyst' })
  assert.equal(clear(), null, 'an existing conversation keeps its role')
  assert.equal(chip()!.tabIndex, 0, 'without a clear button the chip itself is focusable so the tooltip stays reachable')
  const readOnly = await tooltipAfterFocus(chip()!)
  assert.match(readOnly, /capabilities\.experts\.currentRole name=Analyst/)
  assert.doesNotMatch(readOnly, /clearHint/, 'an existing conversation gets no switch hint')
  state.sessionResources = { s: { expert: { ...writer, name: 'Writer (session copy)' } } }
  await render({ sessionId: 's', expertId: 'analyst' })
  assert.equal(chip()!.querySelector('.composer-expert-name')!.textContent, 'Writer (session copy)', 'the session resource state wins over the catalog')
  await render({ sessionId: 's', expertId: 'analyst', configurationRevision: 2, onSelect() {} })
  assert.equal(chip()!.querySelector('.composer-expert-name')!.textContent, 'Analyst', 'older resource identity cannot undo a confirmed switch')
  await render({ sessionId: 's', expertId: '', configurationRevision: 3, onSelect() {} })
  assert.equal(chip()!.querySelector('.composer-expert-name')!.textContent, 'home.generalExpert', 'returning to general must not retain a stale specialist')
  await render({ sessionId: 's', expertId: '', configurationRevision: 3, disabled: true, onSelect() {} })
  assert.equal(chip()!.matches(':disabled'), true, 'unsafe boundaries disable the role menu')
  const chosen: string[] = []
  await render({ sessionId: 's', expertId: 'analyst', configurationRevision: 3, onSelect: (id: string) => chosen.push(id) })
  await act(async () => chip()!.click())
  await dom.settle()
  const general = Array.from(document.querySelectorAll<HTMLElement>('[role=menuitemradio]')).find(item => item.textContent?.includes('home.generalExpert'))
  assert.ok(general, 'the real role menu offers the general assistant')
  await act(async () => general.click())
  assert.deepEqual(chosen, [''], 'the menu submits one explicit same-task role change')
  assert.equal(chip()!.querySelector('.composer-expert-name')!.textContent, 'Analyst', 'selection is not shown as confirmed before the server reply')
})
