/**
 * [INPUT]: 依赖真实模型菜单、思考能力表、隔离 DOM 与账号设置替身。
 * [OUTPUT]: 验证模型分组、实际档位选中与偏好恢复。切换模型时不写入推断值。深度与模型项的焦点高亮互不串用。异步保存期间菜单忙碌、提示不插入且压缩禁用。滑板组件在这个替身里不测量。
 * [POS]: 会话控件的回归入口。十语热切换验证模型归属与共享者回退，选择仍提交原资源 ID。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
import { test, type TestContext } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import type { i18n } from 'i18next'
import { useTranslation } from 'react-i18next'
import { DESKTOP_LOCALES } from '../../../packages/protocol/src/desktop-locale.ts'
import type { ModelListing, ModelThinking, ThinkingEffort } from '@monkeyai/protocol'
import * as protocol from '@monkeyai/protocol'
import * as resources from '../src/features/settings/resources.ts'
import * as modelBrand from '../src/shared/model-brand.ts'
import * as thinking from '../src/features/sessions/thinking.ts'
import { errorMessage } from '../src/shared/errors.ts'
import * as React from 'react'
import { createMarkdownDom } from './helpers/markdown-dom.ts'
import { createSourceLoader, fakeTranslation, initTestI18n } from './helpers/load-source.ts'

const require = createRequire(import.meta.url)
const ts = require('typescript')
const jsx = require('react/jsx-runtime')
const code = ts.transpileModule(readFileSync(new URL('../src/widgets/session-controls/SessionControls.tsx', import.meta.url), 'utf8'), {
  compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022, jsx: ts.JsxEmit.ReactJSX },
}).outputText

function fixture(modelId = 'team', preference: ModelThinking | null = { enabled: true, effort: 'high' }, remembered: Record<string, ModelThinking> = {}, sharedModel: Partial<ModelListing> = {}) {
  const calls: { kind: string; args: unknown[] }[] = []
  const saved: Record<string, ModelThinking> = { ...remembered }
  const errors: string[] = []
  const errorTitles: string[] = []
  let rememberError: Error | null = null
  const auth = { account: { id: 'account', user: { id: 'me' } } }
  const useAuth = Object.assign((selector: (state: unknown) => unknown) => selector(auth), { getState: () => auth })
  let apply = async () => {}
  const dependencies: Record<string, unknown> = {
    react: { Fragment: Symbol.for('react.fragment'), useEffect: () => {}, useLayoutEffect: () => {}, useId: () => 'model-kinds', useRef: (value: unknown) => ({ current: value }), useState: (value: unknown) => [value, () => {}] },
    'react/jsx-runtime': jsx,
    'react-i18next': { useTranslation: () => ({ t: (key: string) => key, i18n: { language: 'zh-CN' } }) },
    '@hugeicons/react': { HugeiconsIcon: 'Icon' },
    '@hugeicons/core-free-icons': {},
    '@monkeyai/ui/components/button': { Button: 'Button' },
    '@monkeyai/ui/hooks/use-mobile': { useIsMobile: () => false },
    '@/shared/ui/PickerSearchInput': { PickerSearchInput: 'PickerSearchInput' },
    '@monkeyai/ui/components/tabs': new Proxy({}, { get: (_, name) => String(name) }),
    '@monkeyai/ui/components/sliding-indicator': { useSlidingIndicator: () => null, slidingIndicatorVars: () => ({}) },
    '@monkeyai/protocol/models': protocol,
    '@/features/sessions/useMediaModels': { useMediaModels: () => ({ groups: [], saving: false }) },
    '@/features/settings/useSettingsDialog': { useSettingsDialog: () => ({ show: (section: string) => calls.push({ kind: 'manage', args: [section] }) }) },
    '@monkeyai/ui/components/dropdown-menu': new Proxy({}, { get: (_, name) => String(name) }),
    '@monkeyai/ui/lib/utils': { cn: (...values: unknown[]) => values.filter(Boolean).join(' ') },
    '@/entities/account/store': { useAuth },
    '@/entities/branding/useBranding': { useBranding: () => ({ workspaceName: '研发团队' }) },
    './session-controls.css': {},
    '@/features/settings/store': {
      useSettings: (selector: (state: unknown) => unknown) =>
        selector({
          config: { models: { thinking: saved } },
          rememberThinking: async (id: string, value: ModelThinking) => {
            if (rememberError) throw rememberError
            saved[id] = value
          },
        }),
    },
    '@/shared/notify-error': { notifyError: (error: unknown, title: string) => { errors.push(errorMessage(error)); errorTitles.push(title) } },
    '@/features/settings/resources': resources,
    '@/shared/model-brand': modelBrand,
    '@/features/sessions/thinking': thinking,
  }
  const module = { exports: {} as any }
  new Function('require', 'exports', 'module', code)(
    (name: string) => {
      if (name === '@monkeyai/protocol') return protocol
      if (!(name in dependencies)) throw new Error('Unexpected dependency: ' + name)
      return dependencies[name]
    },
    module.exports,
    module,
  )
  const models = ['team', 'mine', 'shared'].map(
    (id): ModelListing => ({
      id,
      model: 'wire-' + id,
      display_name: 'Same model',
      protocol: id === 'shared' ? 'anthropic' : 'openai_responses',
      ownership_type: id === 'team' ? 'system' : 'user',
      user: { id: id === 'mine' ? 'me' : 'other', name: 'Owner' },
      source: id === 'team' ? 'system' : id === 'mine' ? 'mine' : 'shared',
      ready: true,
      context_window_tokens: 128000,
      max_output_tokens: 8000,
      supports_vision: true,
      credit_multiplier: 1,
      ...(id === 'shared' ? sharedModel : {}),
    }),
  )
  const tree = module.exports.SessionControls({
    models,
    modelId,
    thinking: preference,
    onModelChange: async (...args: unknown[]) => {
      calls.push({ kind: 'model', args })
      await apply()
    },
    onThinkingChange: async (...args: unknown[]) => {
      calls.push({ kind: 'thinking', args })
      await apply()
    },
  })
  return {
    tree,
    calls,
    saved,
    errors,
    errorTitles,
    failRemember: (error: Error) => { rememberError = error },
    auth,
    onApply: (fn: () => Promise<void>) => {
      apply = fn
    },
  }
}

function elements(node: any): any[] {
  if (Array.isArray(node)) return node.flatMap(elements)
  if (!node || typeof node !== 'object' || !node.props) return []
  return [node, ...elements(node.props.children)]
}

function textContent(node: any): string {
  if (Array.isArray(node)) return node.map(textContent).join(' ')
  if (typeof node === 'string' || typeof node === 'number') return String(node)
  return node?.props ? textContent(node.props.children) : ''
}

test('model rows group owners before sorting names, the trigger shows only the model name, and thinking sits inside the popup', async () => {
  const f = fixture('shared', { enabled: true, effort: 'high' }, {}, { credit_multiplier: 0.25 })
  const nodes = elements(f.tree)
  const menu = nodes.find(node => node.props.className === 'composer-menu composer-model-menu')
  const rows = elements(menu).filter(node => node.props.className === 'composer-menu-model-row')
  assert.deepEqual(rows.map(node => node.key), ['team', 'mine', 'shared'])
  assert.doesNotMatch(textContent(rows[0]), /研发团队/)
  assert.doesNotMatch(textContent(rows[1]), /session\.modelGroups\.mine/)
  for (const row of rows.slice(0, 2)) assert.equal(elements(row).some(node => node.props.className === 'composer-model-owner'), false)
  // 只有团队模型按积分计费：团队行显示倍率，我的与他人分享的行不显示
  assert.match(textContent(rows[0]), /1×/)
  assert.equal(elements(rows[1]).some(node => node.props.className === 'composer-model-rate'), false)
  assert.equal(elements(rows[2]).some(node => node.props.className === 'composer-model-rate'), false)
  assert.equal(textContent(rows[2]).trim(), 'Same model Owner')
  assert.doesNotMatch(rows.slice(1).map(textContent).join(' '), /×|creditRate/)
  assert.doesNotMatch(rows[2].props['aria-label'], /×|creditRate/)
  assert.doesNotMatch(rows.map(textContent).join(' '), /OpenAI|Anthropic|thinkingShort/)
  const trigger = nodes.filter(node => node.type === 'DropdownMenuTrigger')
  assert.equal(trigger.length, 1)
  assert.equal(textContent(trigger[0]).trim(), 'Same model', '工具栏只放模型名，思考深度在弹窗里')
  assert.match(trigger[0].props.render.props.title, /thinkingDepth: session\.thinkingShort\.high/, '悬停提示仍写明当前深度')
  assert.ok(nodes.some(node => node.type === 'PickerSearchInput' && node.props['aria-label'] === 'session.modelSearch'))
  assert.deepEqual(f.calls, [])
  const thinkingMenu = nodes.find(node => node.props.className === 'composer-thinking-options')
  const choices = elements(thinkingMenu).filter(node => node.type === 'DropdownMenuRadioItem').map(node => node.props.value)
  assert.ok(choices.includes('xhigh'))
  assert.equal(choices.includes('max'), false)
  assert.equal(choices.includes('default'), false)
  assert.equal(choices.includes('auto'), false)
  await elements(thinkingMenu).find(node => node.type === 'DropdownMenuRadioGroup').props.onValueChange('xhigh')
  assert.deepEqual(f.calls, [{ kind: 'thinking', args: [{ enabled: true, effort: 'xhigh' }] }])
  assert.deepEqual(f.saved.shared, { enabled: true, effort: 'xhigh' })
  const updated = elements(fixture('shared', { enabled: true, effort: 'xhigh' }).tree)
  assert.equal(updated.find(node => node.props.className === 'composer-thinking-options').props.value, 'xhigh')
  assert.match(updated.find(node => node.type === 'DropdownMenuTrigger').props.render.props.title, /thinkingShort\.xhigh/)
})

test('clicking an unseen model uses medium thinking; clicking the active model retains its depth', async () => {
  const f = fixture()
  const row = elements(f.tree).find((node) => node.props.className === 'composer-menu-model-row' && node.key === 'shared')
  await elements(row)
    .find((node) => node.type === 'DropdownMenuRadioItem')
    .props.onClick()
  assert.deepEqual(f.calls, [{ kind: 'model', args: ['shared', { enabled: true, effort: 'medium' }] }])
  assert.deepEqual(f.saved, {})
  const current = fixture()
  const selected = elements(current.tree).find((node) => node.props.className === 'composer-menu-model-row' && node.key === 'team')
  await elements(selected)
    .find((node) => node.type === 'DropdownMenuRadioItem')
    .props.onClick()
  assert.deepEqual(current.calls, [])
})

test('the current model offers depth as inline segments without switching models', async () => {
  const f = fixture()
  const submenu = elements(f.tree).find((node) => node.props.className === 'composer-thinking-options')
  const nodes = elements(submenu)
  assert.ok(nodes.filter(node => node.type === 'DropdownMenuRadioItem').every(node => node.props.disabled === false), '思考深度直接在弹窗里分段可选')
  assert.ok(nodes.filter(node => node.type === 'DropdownMenuRadioItem').every(node => node.props.closeOnClick === false), '调深度不关闭弹窗')
  const choices = nodes.find((node) => node.type === 'DropdownMenuRadioGroup')
  assert.equal(choices.props.value, 'high')
  await choices.props.onValueChange('high')
  assert.deepEqual(f.calls, [])
  await choices.props.onValueChange('low')
  assert.deepEqual(f.calls, [{ kind: 'thinking', args: [{ enabled: true, effort: 'low' }] }])
})

test('reselecting a model restores its remembered level or off choice by resource ID', async () => {
  for (const preference of [{ enabled: true, effort: 'low' }, { enabled: false }] as ModelThinking[]) {
    const f = fixture('team', null, { shared: preference, mine: { enabled: true, effort: 'high' } })
    const row = elements(f.tree).find((node) => node.props.className === 'composer-menu-model-row' && node.key === 'shared')
    await elements(row)
      .find((node) => node.type === 'DropdownMenuRadioItem')
      .props.onClick()
    assert.deepEqual(f.calls[0].args, ['shared', preference])
    assert.deepEqual(f.saved.mine, { enabled: true, effort: 'high' })
  }
  assert.deepEqual(thinking.thinkingChoices({ id: 'gpt-id', protocol: 'openai_responses', model: 'gpt@gpt-id' }), ['off', 'minimal', 'low', 'medium', 'high', 'xhigh'])
})

test('目录决定默认档和菜单，显式偏好在档位撤下后保留', async () => {
  const model = { id: 'vllm', protocol: 'openai_chat_completions' as const, model: 'private', reasoning: { supported_efforts: ['low', 'high'] as ThinkingEffort[], default_effort: 'high' as const } }
  assert.deepEqual(thinking.thinkingChoices(model), ['off', 'low', 'high'])
  assert.deepEqual(thinking.thinkingForModel({ enabled: true, effort: 'medium' }, model), { enabled: true, effort: 'medium' })
  assert.equal(thinking.followsModelDefault(null, model), true)
  assert.equal(thinking.followsModelDefault({ enabled: true, effort: 'medium' }, model), false)
  assert.equal(thinking.followsModelDefault({ enabled: true, effort: 'low' }, model), false)
  const always = { ...model, model: 'qwen3.8-2.4t-a95b' }
  assert.deepEqual(thinking.thinkingChoices(always), ['low', 'high'])
  assert.equal(thinking.followsModelDefault({ enabled: false }, always), false)
  assert.deepEqual(thinking.thinkingForModel({ enabled: false }, always), { enabled: true, effort: 'high' })
  assert.deepEqual(thinking.thinkingChoices({ ...model, reasoning: undefined, supports_reasoning: false }), ['off', 'minimal', 'low', 'medium', 'high', 'xhigh'])
  assert.deepEqual(thinking.thinkingChoices({ ...model, reasoning: undefined, supports_reasoning: true }), ['off', 'minimal', 'low', 'medium', 'high', 'xhigh'])
  const off = { ...model, reasoning: { supported_efforts: [], default_effort: 'none' as const } }
  assert.deepEqual(thinking.thinkingChoices(off), ['off'])
  assert.deepEqual(thinking.thinkingForModel({ enabled: true, effort: 'high' }, off), { enabled: true, effort: 'high' })
  const previous = fixture('shared', { enabled: true, effort: 'medium' }, {}, { supports_reasoning: false })
  const historicalMenu = elements(previous.tree).find(node => node.props.className === 'composer-thinking-options')
  assert.equal(historicalMenu.props.value, 'medium')
  assert.deepEqual(elements(historicalMenu).filter(node => node.type === 'DropdownMenuRadioItem').map(node => node.props.value), ['off', 'minimal', 'low', 'medium', 'high', 'xhigh'])
  await historicalMenu.props.onValueChange('low')
  assert.deepEqual(previous.saved.shared, { enabled: true, effort: 'low' })
  const onlyOff = fixture('shared', { enabled: false }, {}, { reasoning: off.reasoning })
  assert.ok(!elements(onlyOff.tree).some(node => node.props.className === 'composer-thinking-options'))
})

test('未记住档位时直接选中模型默认强度，选择模型不会写个人偏好', async () => {
  const reasoning = { supported_efforts: ['low', 'high'] as ThinkingEffort[], default_effort: 'high' as const }
  const unseen = fixture('team', null, {}, { reasoning })
  await elements(unseen.tree).find(node => node.props.className === 'composer-menu-model-row' && node.key === 'shared').props.onClick()
  assert.deepEqual(unseen.calls, [{ kind: 'model', args: ['shared', null] }])
  assert.deepEqual(unseen.saved, {})
  const inherited = fixture('shared', null, {}, { reasoning })
  const menu = elements(inherited.tree).find(node => node.props.className === 'composer-thinking-options')
  assert.equal(menu.props.value, 'high')
  assert.deepEqual(elements(menu).filter(node => node.type === 'DropdownMenuRadioItem').map(node => node.props.value), ['off', 'low', 'high'])
  await elements(inherited.tree).find(node => node.props.className === 'composer-menu-model-row' && node.key === 'shared').props.onClick()
  assert.deepEqual(inherited.saved, {})
  assert.deepEqual(inherited.calls, [])
})

test('failed depth changes and account switches cannot save a choice for the new account', async () => {
  for (const kind of ['failed', 'account']) {
    const f = fixture()
    f.onApply(async () => {
      if (kind === 'failed') throw new Error('rejected')
      f.auth.account.id = 'another-account'
    })
    const menu = elements(f.tree).find(node => node.props.className === 'composer-thinking-options')
    await menu.props.onValueChange('low')
    assert.deepEqual(f.saved, {})
    if (kind === 'failed') assert.deepEqual(f.errors, ['rejected'])
  }
})

test('DeepSeek V4 exposes its current model efforts through Anthropic and restores valid preferences', async () => {
  const f = fixture('shared', { enabled: true, effort: 'medium' }, {}, { model: 'deepseek-v4-flash', protocol: 'anthropic', display_name: 'Team model' })
  const menu = elements(f.tree).find(node => node.props.className === 'composer-thinking-options')
  assert.deepEqual(elements(menu).filter(node => node.type === 'DropdownMenuRadioItem').map(node => node.props.value), ['off', 'minimal', 'low', 'medium', 'high', 'xhigh'])
  await elements(menu).find(node => node.type === 'DropdownMenuRadioGroup').props.onValueChange('high')
  assert.deepEqual(f.calls, [{ kind: 'thinking', args: [{ enabled: true, effort: 'high' }] }])
  assert.deepEqual(f.saved.shared, { enabled: true, effort: 'high' })
  assert.deepEqual(f.errors, [])
  for (const savedEffort of ['high', 'xhigh'] as const) {
    const remembered = fixture('team', null, { shared: { enabled: true, effort: savedEffort } }, { model: 'deepseek-v4-flash', protocol: 'anthropic' })
    const row = elements(remembered.tree).find(node => node.props.className === 'composer-menu-model-row' && node.key === 'shared')
    await elements(row).find(node => node.type === 'DropdownMenuRadioItem').props.onClick()
    assert.deepEqual(remembered.calls[0].args, ['shared', { enabled: true, effort: savedEffort }])
  }
})

test('declared thinking efforts override the five-level client fallback', () => {
  const kimi = fixture('shared', { enabled: true, effort: 'high' }, {}, { model: 'kimi-k3', protocol: 'anthropic' })
  const kimiMenu = elements(kimi.tree).find(node => node.props.className === 'composer-thinking-options')
  assert.deepEqual(elements(kimiMenu).filter(node => node.type === 'DropdownMenuRadioItem').map(node => node.props.value), ['low', 'high', 'max'])

  const fallback = fixture('shared', { enabled: true, effort: 'medium' }, {}, { model: 'kimi-k2.5', protocol: 'anthropic' })
  const fallbackMenu = elements(fallback.tree).find(node => node.props.className === 'composer-thinking-options')
  assert.deepEqual(elements(fallbackMenu).filter(node => node.type === 'DropdownMenuRadioItem').map(node => node.props.value), ['off', 'minimal', 'low', 'medium', 'high', 'xhigh'])
})

test('wrapped configuration errors show their actual reason once and do not remember the rejected choice', async () => {
  const f = fixture('shared')
  f.onApply(async () => { throw Object.assign(new Error('Internal error'), { data: { details: 'thinking effort "max" is not supported by this model (supported: high, xhigh)' } }) })
  const menu = elements(f.tree).find(node => node.props.className === 'composer-thinking-options')
  await elements(menu).find(node => node.type === 'DropdownMenuRadioGroup').props.onValueChange('max')
  assert.deepEqual(f.errors, ['thinking effort "max" is not supported by this model (supported: high, xhigh)'])
  assert.deepEqual(f.saved, {})
})

test('a preference save failure is distinguished from an already applied depth change', async () => {
  const f = fixture()
  f.failRemember(new Error('Preferences could not be written'))
  const menu = elements(f.tree).find(node => node.props.className === 'composer-thinking-options')
  await menu.props.onValueChange('low')
  assert.equal(f.calls[0].kind, 'thinking')
  assert.deepEqual(f.errorTitles, ['errors.rememberThinking'])
  assert.deepEqual(f.errors, ['Preferences could not be written'])
})

// -- 真实菜单：覆盖搜索、所有者识别、键盘焦点与弹窗内思考入口。 --
async function mountControls(t: TestContext, locale?: i18n) {
  const dom = createMarkdownDom()
  const { createRoot } = require('react-dom/client')
  const calls: { kind: string; args: unknown[] }[] = []
  const saved: Record<string, ModelThinking> = { shared: { enabled: false } }
  const account = { id: 'account', user: { id: 'me' } }
  const loader = createSourceLoader({
    '@hugeicons/core-free-icons': await import('@hugeicons/core-free-icons'),
    '@hugeicons/react': await import('@hugeicons/react'),
    'react-i18next': locale ? { useTranslation: () => useTranslation(undefined, { i18n: locale }) } : fakeTranslation(),
    '@/features/sessions/useMediaModels': { useMediaModels: () => ({ groups: [], saving: false }) },
    '@/entities/account/store': { useAuth: Object.assign((select: any) => select({ account }), { getState: () => ({ account }) }) },
    '@/entities/branding/useBranding': { useBranding: () => ({ workspaceName: '研发团队' }) },
    '@/features/settings/store': { useSettings: (select: any) => select({ config: { models: { thinking: saved } }, rememberThinking: async (id: string, next: ModelThinking) => { saved[id] = next } }) },
    '@/features/settings/useSettingsDialog': { useSettingsDialog: () => ({ show: (section: string) => calls.push({ kind: 'manage', args: [section] }) }) },
  })
  const { SessionControls } = loader.load(loader.source('widgets/session-controls/SessionControls.tsx'))
  const base = { protocol: 'openai_responses', ownership_type: 'user', ready: true, context_window_tokens: 128000, max_output_tokens: 8000, supports_vision: true }
  const models = [
    { ...base, id: 'team', model: 'gpt', display_name: 'Zulu model', source: 'system', ownership_type: 'system', user: { id: 'admin', name: 'Admin' }, credit_multiplier: 1 },
    { ...base, id: 'mine', model: 'deepseek-chat@mine', display_name: 'deepseek-flash', source: 'mine', user: { id: 'me', name: 'Me' }, credit_multiplier: 0.5 },
    { ...base, id: 'shared', model: 'deepseek-v3@shared', display_name: 'deepseek-flash', source: 'shared', user: { id: 'colleague', name: '小陈', email: 'chen@example.invalid' }, credit_multiplier: 1.25 },
    { ...base, id: 'unavailable', model: 'kimi-k3', display_name: 'Unavailable model', source: 'shared', user: { id: 'no-name', name: '', email: 'owner@example.invalid' }, ready: false, credit_multiplier: 0 },
    { ...base, id: 'alias', model: 'deepseek-r1', display_name: 'Claude helper', source: 'mine', user: { id: 'me', name: 'Me' }, credit_multiplier: 2 },
    { ...base, id: 'custom', model: 'house-blend-7', display_name: 'Custom model', source: 'mine', user: { id: 'me', name: 'Me' }, credit_multiplier: 1 },
  ]
  const container = document.createElement('div')
  document.body.append(container)
  const root = createRoot(container)
  const props = {
    models, modelId: 'team', thinking: { enabled: true, effort: 'high' } as ModelThinking, disabled: false,
    onModelChange: async (id: string, next: ModelThinking) => {
      calls.push({ kind: 'model', args: [id, next] })
      props.modelId = id
      props.thinking = next
      root.render(React.createElement(SessionControls, props))
    },
    onThinkingChange: async (next: ModelThinking) => {
      calls.push({ kind: 'thinking', args: [next] })
      props.thinking = next
      root.render(React.createElement(SessionControls, props))
    },
  }
  t.after(async () => {
    await React.act(async () => root.unmount())
    container.remove()
    dom.close()
  })
  async function render(overrides: Partial<typeof props> = {}) {
    Object.assign(props, overrides)
    await React.act(async () => root.render(React.createElement(SessionControls, props)))
    await dom.settle()
  }
  async function click(element: HTMLElement) {
    assert.ok(element)
    await React.act(async () => element.click())
    await dom.settle()
  }
  async function search(value: string) {
    const input = document.querySelector<HTMLInputElement>('.composer-model-search input')!
    await React.act(async () => {
      input.focus()
      Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, 'value')!.set!.call(input, value)
      input.dispatchEvent(new window.Event('input', { bubbles: true }))
    })
    await dom.settle()
    return input
  }
  await render()
  return { dom, container, models, calls, saved, render, click, search }
}

test('十语模型菜单保留分享人原名，缺少分享人时显示模型归属', async t => {
  const languages = DESKTOP_LOCALES.map(item => item.value)
  const locale = await initTestI18n(...languages)
  const f = await mountControls(t, locale)
  await f.render({ models: f.models.map(model => model.id === 'unavailable' ? { ...model, user: { id: 'no-name', name: '' } } : model) })
  await f.click(f.container.querySelector('.composer-model')!)
  const menu = document.querySelector<HTMLElement>('.composer-model-menu[data-open]')!
  const mine = menu.querySelector<HTMLElement>('[data-category="mine"]')!
  const shared = [...menu.querySelectorAll<HTMLElement>('[data-category="shared"]')].find(row => row.textContent?.includes('小陈'))!
  const fallback = menu.querySelector<HTMLElement>('[data-category="shared"][aria-disabled="true"] .composer-model-owner')!
  await React.act(async () => shared.focus())
  for (const language of languages) {
    await React.act(async () => { await locale.changeLanguage(language) })
    assert.ok(mine.getAttribute('aria-label')?.includes(locale.t('session.modelGroups.mine')), language)
    assert.equal(fallback.textContent, locale.t('session.modelGroups.shared'))
    if (language === 'ja-JP') assert.equal(fallback.textContent, '共有モデル')
    if (language === 'ko-KR') assert.match(mine.title, /내 모델/)
    assert.equal(shared.querySelector('.composer-model-owner')?.textContent, '小陈')
    assert.equal(document.activeElement, shared)
    assert.equal(f.calls.length, 0)
  }
  await f.click(shared)
  assert.deepEqual(f.calls, [{ kind: 'model', args: ['shared', { enabled: false }] }])
})

test('model search keeps owners and team rates visible and keyboard selection targets the matching resource', async t => {
  const f = await mountControls(t)
  await f.click(f.container.querySelector('.composer-model')!)
  const menu = document.querySelector<HTMLElement>('.composer-model-menu[data-open]')!
  const rows = [...menu.querySelectorAll<HTMLElement>('.composer-menu-model-row')]
  assert.equal(rows.length, 6)
  assert.deepEqual(rows.map(row => row.querySelector('.composer-menu-model-name')!.textContent), ['Zulu model', 'Claude helper', 'Custom model', 'deepseek-flash', 'deepseek-flash', 'Unavailable model'])
  assert.deepEqual([...menu.querySelectorAll('.composer-model-list [data-slot="dropdown-menu-label"]')].map(label => label.textContent), ['settings.resources.categories.team', 'settings.resources.categories.mine', 'settings.resources.categories.shared'])
  assert.equal(rows[0].getAttribute('aria-checked'), 'true')
  assert.equal(rows[0].querySelector('.composer-model-owner'), null)
  assert.match(rows[0].getAttribute('aria-label')!, /研发团队/)
  assert.equal(rows[0].querySelector('.composer-model-rate')!.textContent, '1×')
  assert.match(rows[0].getAttribute('aria-label')!, /settings\.models\.creditRate: 1×/)
  const mine = rows.find(row => row.querySelector('.composer-menu-model-name')!.textContent === 'deepseek-flash' && !row.querySelector('.composer-model-owner'))!
  const shared = rows.find(row => row.querySelector('.composer-model-owner')?.textContent === '小陈')!
  // 自己配置与他人分享的模型走所有者的密钥，不显示倍率
  assert.equal(mine.querySelector('.composer-model-rate'), null)
  assert.equal(mine.getAttribute('data-category'), 'mine')
  assert.equal(shared.querySelector('.composer-model-rate'), null)
  assert.match(shared.getAttribute('aria-label')!, /^deepseek-flash · 小陈$/)
  const unavailable = rows.find(row => row.getAttribute('aria-disabled') === 'true')!
  assert.equal(unavailable.querySelector('.composer-model-owner')!.textContent, 'owner@example.invalid')
  assert.equal(unavailable.querySelector('.composer-model-rate'), null)
  assert.doesNotMatch([mine, shared, unavailable].map(row => row.textContent).join(' '), /×/)
  assert.doesNotMatch(rows.map(row => row.textContent).join(' '), /OpenAI|Anthropic|deepseek-chat|deepseek-v3|thinkingShort/)
  const alias = rows.find(row => row.querySelector('.composer-menu-model-name')!.textContent === 'Claude helper')!
  assert.equal(alias.querySelector('img')!.src, mine.querySelector('img')!.src, '品牌取上游型号，不取自定义名称')
  const customIcon = rows.find(row => row.querySelector('.composer-menu-model-name')!.textContent === 'Custom model')!.querySelector('.composer-model-icon')!
  assert.ok(customIcon.querySelector('svg'), '未知品牌使用通用模型图标')
  assert.equal(customIcon.querySelector('img'), null)
  assert.equal(customIcon.textContent, '', '图标不再回退为首字母')

  const input = await f.search('小陈')
  assert.equal(menu.querySelectorAll('.composer-menu-model-row').length, 1)
  await React.act(async () => input.dispatchEvent(new window.KeyboardEvent('keydown', { key: 'ArrowDown', bubbles: true })))
  await f.dom.settle()
  const choice = menu.querySelector<HTMLElement>('[role="menuitemradio"]')!
  assert.equal(document.activeElement, choice)
  await f.click(choice)
  assert.deepEqual(f.calls, [{ kind: 'model', args: ['shared', { enabled: false }] }])
  assert.equal(f.container.querySelector('.composer-model-name')!.textContent, 'deepseek-flash')
  assert.equal(f.container.querySelector('.composer-model-depth'), null, '工具栏不再显示思考深度')
  assert.match(f.container.querySelector('.composer-model')!.getAttribute('aria-label')!, /thinkingShort\.off/)
  assert.equal(f.container.querySelectorAll('button').length, 1)

  await f.click(f.container.querySelector('.composer-model')!)
  assert.equal(document.querySelectorAll('.composer-model-menu[data-open] .composer-menu-model-row').length, 6)
  assert.match(document.querySelector('.composer-model-menu[data-open] .composer-menu-model-row')!.textContent!, /Zulu model/, '当前模型不会挤到团队模型之前')
  assert.equal(document.querySelector('.composer-thinking-options [aria-checked="true"]')!.textContent, 'session.thinkingShort.off')
  await f.search('not-a-model')
  assert.match(document.querySelector('.composer-model-menu[data-open]')!.textContent!, /capabilities.noMatches/)
  const manage = document.querySelector<HTMLElement>('.composer-model-menu[data-open] .composer-model-manage')!
  const emptySearch = document.querySelector<HTMLInputElement>('.composer-model-search input')!
  await React.act(async () => emptySearch.dispatchEvent(new window.KeyboardEvent('keydown', { key: 'ArrowDown', bubbles: true })))
  await f.dom.settle()
  // 没有匹配的模型时，↓ 落到当前思考深度；比较文字，不让断言失败时去打印整棵 DOM。
  assert.equal(document.activeElement?.textContent, 'session.thinkingShort.off')
  assert.equal(document.activeElement?.getAttribute('aria-checked'), 'true')
  await f.click(manage)
  assert.deepEqual(f.calls.at(-1), { kind: 'manage', args: ['models'] })
})

test('thinking depth is a row of segments in the popup that applies in place; disabled controls close the popup', async t => {
  const f = await mountControls(t)
  assert.equal(f.container.querySelectorAll('button').length, 1)
  assert.equal(f.container.querySelector('button')!.textContent, 'Zulu model', '工具栏只放模型名')
  await f.click(f.container.querySelector('.composer-model')!)
  const menu = document.querySelector<HTMLElement>('.composer-model-menu[data-open]')!
  const segments = () => [...menu.querySelectorAll<HTMLElement>('.composer-thinking-options [role="menuitemradio"]')]
  assert.deepEqual(segments().map(item => item.textContent), ['session.thinkingShort.off', 'session.thinkingShort.minimal', 'session.thinkingShort.low', 'session.thinkingShort.medium', 'session.thinkingShort.high', 'session.thinkingShort.xhigh'])
  assert.equal(segments()[0].getAttribute('data-off'), 'true', '「关闭」和各档之间隔开')
  assert.equal(menu.querySelector('.composer-thinking-options [aria-checked="true"]')!.textContent, 'session.thinkingShort.high')
  assert.equal(document.querySelector('.composer-thinking-menu'), null, '分段放得下时直接选档')
  const low = segments().find(item => item.textContent === 'session.thinkingShort.low')!
  await React.act(async () => low.focus())
  await f.dom.settle()
  assert.equal(menu.querySelectorAll('.composer-menu-model-row[data-highlighted]').length, 0, '聚焦深度时模型行不跟着高亮')
  assert.equal(menu.querySelectorAll('[role="menuitemradio"][data-highlighted]').length, 1, '菜单只有当前焦点项高亮')
  await f.click(low)
  assert.deepEqual(f.calls, [{ kind: 'thinking', args: [{ enabled: true, effort: 'low' }] }])
  assert.deepEqual(f.saved.team, { enabled: true, effort: 'low' })
  assert.ok(document.querySelector('.composer-model-menu[data-open]'), '调深度后弹窗留着，能看到新档位')
  assert.equal(document.querySelector('.composer-thinking-options [aria-checked="true"]')!.textContent, 'session.thinkingShort.low')
  assert.equal(menu.querySelectorAll('.composer-menu-model-row[data-highlighted]').length, 0, '保存深度后不产生模型行高亮')
  assert.match(f.container.querySelector('button')!.getAttribute('aria-label')!, /thinkingDepth.*thinkingShort.low/)
  await f.search('小陈')
  assert.equal(document.querySelectorAll('.composer-model-list .composer-menu-model-row').length, 1)
  assert.equal(document.querySelector('.composer-model-list .composer-model-owner')!.textContent, '小陈')
  await f.render({ disabled: true })
  assert.equal(document.querySelector('.composer-model-menu[data-open]'), null)
  assert.equal(f.container.querySelector('.composer-model')!.getAttribute('aria-disabled'), 'true')
  await f.click(f.container.querySelector('.composer-model')!)
  assert.equal(document.querySelector('.composer-model-menu[data-open]'), null)
})

test('context usage lives in the popup with compaction, the trigger warns from 80%, and a running task can still open it read-only', async t => {
  const f = await mountControls(t)
  const compactions: string[] = []
  await f.render({ context: { used: 41000, size: 128000 }, onCompact: async () => { compactions.push('compact') } } as any)
  assert.equal(f.container.querySelector('.composer-model-alert'), null, '用量不高时工具栏不提示')
  assert.match(f.container.querySelector<HTMLElement>('.composer-model')!.title, /composer\.contextLabel used=41,000 size=128,000 \(32%\)/, '悬停提示写明精确用量')
  await f.click(f.container.querySelector('.composer-model')!)
  const section = () => document.querySelector<HTMLElement>('.composer-model-menu[data-open] .composer-model-context-usage')!
  assert.equal(section().querySelector('.composer-model-context-value')!.textContent, '41K / 128K · 32%')
  assert.equal(section().querySelector<HTMLElement>('.composer-model-meter > i')!.style.width, '32.03125%')
  assert.equal(section().getAttribute('data-level'), null)
  assert.match(section().textContent!, /session\.contextCompactHint/)
  const compact = section().querySelector<HTMLElement>('.composer-model-compact')!
  assert.equal(compact.getAttribute('aria-disabled'), null)
  await f.click(compact)
  assert.deepEqual(compactions, ['compact'])
  assert.equal(document.querySelector('.composer-model-menu[data-open]'), null, '压缩后关闭弹窗')

  await f.render({ context: { used: 113000 } } as any)
  assert.ok(f.container.querySelector('.composer-model-alert'), '到 80% 名字后面亮警示色小点')
  assert.equal(f.container.querySelector('.composer-model')!.getAttribute('data-context-level'), 'high')
  await f.click(f.container.querySelector('.composer-model')!)
  assert.equal(section().getAttribute('data-level'), 'high')
  assert.equal(section().querySelector('.composer-model-context-value')!.textContent, '113K / 128K · 88%', '容量缺省时取当前模型的上下文窗口')
  assert.match(section().textContent!, /session\.contextAlmostFull/)
  await f.click(f.container.querySelector('.composer-model')!)
  await f.render({ context: { used: 130000, size: 128000 } } as any)
  assert.equal(f.container.querySelector('.composer-model')!.getAttribute('data-context-level'), 'full')

  // 任务执行中：能打开查看用量，不能切换模型、深度或压缩。
  await f.render({ viewOnly: true } as any)
  assert.equal(f.container.querySelector('.composer-model')!.getAttribute('aria-disabled'), null, '只看态的入口不显示为禁用')
  await f.click(f.container.querySelector('.composer-model')!)
  const menu = document.querySelector<HTMLElement>('.composer-model-menu[data-open]')!
  assert.ok(menu, '执行中也能打开查看')
  assert.equal(menu.querySelector('.composer-model-locked')!.textContent, 'session.modelLocked')
  assert.ok([...menu.querySelectorAll('.composer-menu-model-row')].every(row => row.getAttribute('aria-disabled') === 'true'))
  assert.ok([...menu.querySelectorAll('.composer-thinking-options [role="menuitemradio"]')].every(item => item.getAttribute('aria-disabled') === 'true'))
  assert.equal(section().querySelector('.composer-model-compact')!.getAttribute('aria-disabled'), 'true')
  assert.equal(section().querySelector<HTMLElement>('.composer-model-compact')!.title, 'composer.compactBusy')
  await f.click(menu.querySelector<HTMLElement>('.composer-menu-model-row')!)
  assert.deepEqual(f.calls, [], '只看态不提交任何修改')

  // 首页、新会话没有用量：不显示上下文这一块，也不提示。
  await f.render({ viewOnly: false, context: undefined } as any)
  assert.equal(document.querySelector('.composer-model-context-usage'), null)
  assert.equal(f.container.querySelector('.composer-model-alert'), null)
})

test('pending thinking changes keep the menu busy and block compaction without inserting a lock hint', async t => {
  const f = await mountControls(t)
  let release!: () => void
  const saving = new Promise<void>(resolve => { release = resolve })
  let compactions = 0
  await f.render({
    context: { used: 41000, size: 128000 },
    onCompact: () => { compactions++ },
    onThinkingChange: () => saving,
  } as any)
  await f.click(f.container.querySelector('.composer-model')!)
  const menu = document.querySelector<HTMLElement>('.composer-model-menu[data-open]')!
  const low = [...menu.querySelectorAll<HTMLElement>('.composer-thinking-option')].find(item => item.textContent === 'session.thinkingShort.low')!
  try {
    await f.click(low)
    assert.equal(menu.getAttribute('aria-busy'), 'true')
    const compact = menu.querySelector<HTMLElement>('.composer-model-compact')!
    assert.equal(compact.getAttribute('aria-disabled'), 'true')
    await f.click(compact)
    assert.equal(compactions, 0, '保存期间不能并发压缩')
    assert.ok(menu.hasAttribute('data-open'))
    await f.render({ viewOnly: true } as any)
    assert.equal(menu.querySelector('.composer-model-locked'), null, '父级配置状态不临时插入提示')
    assert.ok(menu.querySelector('.composer-menu-model-row[data-unavailable][data-disabled]'), '不可用模型保留独立标记')
    await f.render({ viewOnly: false } as any)
  } finally {
    await React.act(async () => { release(); await saving })
    await f.dom.settle()
  }
  assert.equal(menu.getAttribute('aria-busy'), 'false')
  assert.equal(menu.querySelector('.composer-model-compact')!.getAttribute('aria-disabled'), null)
})
