/**
 * [INPUT]: 依赖会话模型控件、思考能力表与隔离的界面替身。
 * [OUTPUT]: 验证模型切换、思考档位及偏好恢复的交互契约。
 * [POS]: 会话控件的回归入口；能力目录升级时核对可选项与旧偏好回退。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import type { ModelListing, ModelThinking } from '@monkeyai/protocol'
import * as protocol from '@monkeyai/protocol'
import * as resources from '../src/features/settings/resources.ts'
import * as modelBrand from '../src/shared/model-brand.ts'
import * as thinking from '../src/features/sessions/thinking.ts'
import { errorMessage } from '../src/shared/errors.ts'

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
    react: { Fragment: Symbol.for('react.fragment'), useEffect: () => {}, useState: (value: unknown) => [value, () => {}] },
    'react/jsx-runtime': jsx,
    'react-i18next': { useTranslation: () => ({ t: (key: string) => key }) },
    '@hugeicons/react': { HugeiconsIcon: 'Icon' },
    '@hugeicons/core-free-icons': {},
    '@monkeyai/ui/components/button': { Button: 'Button' },
    '@monkeyai/ui/components/input': { Input: 'Input' },
    '@/features/settings/useSettingsDialog': { useSettingsDialog: () => ({ show: (section: string) => calls.push({ kind: 'manage', args: [section] }) }) },
    '@monkeyai/ui/components/dropdown-menu': new Proxy({}, { get: (_, name) => String(name) }),
    '@monkeyai/ui/lib/utils': { cn: (...values: unknown[]) => values.filter(Boolean).join(' ') },
    '@/entities/account/store': { useAuth },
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

test('the optional thinking submenu can select a model with a specific depth', async () => {
  const f = fixture()
  const nodes = elements(f.tree)
  const menu = nodes.find((node) => node.type === 'DropdownMenuContent')
  assert.deepEqual(nodes.filter(node => node.props.className === 'composer-menu-model-row').map(node => node.key), ['team', 'mine', 'shared'])
  // 列表不分组，来源写在每一行自己身上；同名的几条只补一个真正有差别的字段
  assert.match(textContent(menu), /Same model session\.modelGroups\.team · OpenAI Responses/)
  assert.match(textContent(menu), /Same model session\.modelGroups\.shared · Anthropic/)
  assert.doesNotMatch(textContent(menu), /Owner/)
  assert.ok(nodes.some(node => node.type === 'Input' && node.props['aria-label'] === 'session.modelSearch'))
  assert.equal(nodes.filter((node) => node.type === 'DropdownMenuTrigger').length, 1)
  assert.deepEqual(f.calls, [])
  const submenu = nodes.find((node) => node.type === 'DropdownMenuSub' && node.key === 'shared')
  const children = elements(submenu)
  const choices = children.filter((node) => node.type === 'DropdownMenuRadioItem').map((node) => node.props.value)
  assert.ok(choices.includes('xhigh'))
  assert.equal(choices.includes('max'), false)
  assert.equal(choices.includes('default'), false)
  assert.equal(choices.includes('auto'), false)
  await children.find((node) => node.type === 'DropdownMenuRadioGroup').props.onValueChange('xhigh')
  assert.deepEqual(f.calls, [{ kind: 'model', args: ['shared', { enabled: true, effort: 'xhigh' }] }])
  assert.deepEqual(f.saved.shared, { enabled: true, effort: 'xhigh' })
  const updated = elements(fixture('shared', { enabled: true, effort: 'xhigh' }).tree)
  assert.match(textContent(updated.find((node) => node.type === 'DropdownMenuTrigger')), /thinkingShort.xhigh/)
  const active = updated.find((node) => node.type === 'DropdownMenuSub' && node.key === 'shared')
  assert.match(textContent(elements(active).find((node) => node.type === 'DropdownMenuSubTrigger')), /thinkingShort.xhigh/)
})

test('clicking an unseen model uses medium thinking; clicking the active model retains its depth', async () => {
  const f = fixture()
  const row = elements(f.tree).find((node) => node.props.className === 'composer-menu-model-row' && node.key === 'shared')
  await elements(row)
    .find((node) => node.type === 'DropdownMenuItem')
    .props.onClick()
  assert.deepEqual(f.calls, [{ kind: 'model', args: ['shared', { enabled: true, effort: 'medium' }] }])
  const current = fixture()
  const selected = elements(current.tree).find((node) => node.props.className === 'composer-menu-model-row' && node.key === 'team')
  await elements(selected)
    .find((node) => node.type === 'DropdownMenuItem')
    .props.onClick()
  assert.deepEqual(current.calls, [])
})

test('the current model remains selectable for depth changes without switching models', async () => {
  const f = fixture()
  const submenu = elements(f.tree).find((node) => node.type === 'DropdownMenuSub' && node.key === 'team')
  const nodes = elements(submenu)
  assert.equal(nodes.find((node) => node.type === 'DropdownMenuSubTrigger').props.disabled, false)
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
      .find((node) => node.type === 'DropdownMenuItem')
      .props.onClick()
    assert.deepEqual(f.calls[0].args, ['shared', preference])
    assert.deepEqual(f.saved.mine, { enabled: true, effort: 'high' })
  }
  assert.deepEqual(thinking.thinkingChoices({ id: 'gpt-id', protocol: 'openai_responses', model: 'gpt@gpt-id' }), ['off', 'minimal', 'low', 'medium', 'high', 'xhigh'])
})

test('failed changes and account switches cannot save a choice for the new account', async () => {
  for (const kind of ['failed', 'account']) {
    const f = fixture()
    f.onApply(async () => {
      if (kind === 'failed') throw new Error('rejected')
      f.auth.account.id = 'another-account'
    })
    const row = elements(f.tree).find((node) => node.props.className === 'composer-menu-model-row' && node.key === 'shared')
    await elements(row)
      .find((node) => node.type === 'DropdownMenuItem')
      .props.onClick()
    assert.deepEqual(f.saved, {})
    if (kind === 'failed') assert.deepEqual(f.errors, ['rejected'])
  }
})

test('DeepSeek V4 exposes its current model efforts through Anthropic and restores valid preferences', async () => {
  const f = fixture('shared', { enabled: true, effort: 'medium' }, {}, { model: 'deepseek-v4-flash', protocol: 'anthropic', display_name: 'Team model' })
  const menu = elements(f.tree).find(node => node.type === 'DropdownMenuSub' && node.key === 'shared')
  assert.deepEqual(elements(menu).filter(node => node.type === 'DropdownMenuRadioItem').map(node => node.props.value), ['off', 'minimal', 'low', 'medium', 'high', 'xhigh'])
  await elements(menu).find(node => node.type === 'DropdownMenuRadioGroup').props.onValueChange('high')
  assert.deepEqual(f.calls, [{ kind: 'thinking', args: [{ enabled: true, effort: 'high' }] }])
  assert.deepEqual(f.saved.shared, { enabled: true, effort: 'high' })
  assert.deepEqual(f.errors, [])
  for (const savedEffort of ['high', 'xhigh'] as const) {
    const remembered = fixture('team', null, { shared: { enabled: true, effort: savedEffort } }, { model: 'deepseek-v4-flash', protocol: 'anthropic' })
    const row = elements(remembered.tree).find(node => node.props.className === 'composer-menu-model-row' && node.key === 'shared')
    await elements(row).find(node => node.type === 'DropdownMenuItem').props.onClick()
    assert.deepEqual(remembered.calls[0].args, ['shared', { enabled: true, effort: savedEffort }])
  }
})

test('declared thinking efforts override the five-level client fallback', () => {
  const kimi = fixture('shared', { enabled: true, effort: 'high' }, {}, { model: 'kimi-k3', protocol: 'anthropic' })
  const kimiMenu = elements(kimi.tree).find(node => node.type === 'DropdownMenuSub' && node.key === 'shared')
  assert.deepEqual(elements(kimiMenu).filter(node => node.type === 'DropdownMenuRadioItem').map(node => node.props.value), ['low', 'high', 'max'])

  const fallback = fixture('shared', { enabled: true, effort: 'medium' }, {}, { model: 'kimi-k2.5', protocol: 'anthropic' })
  const fallbackMenu = elements(fallback.tree).find(node => node.type === 'DropdownMenuSub' && node.key === 'shared')
  assert.deepEqual(elements(fallbackMenu).filter(node => node.type === 'DropdownMenuRadioItem').map(node => node.props.value), ['off', 'minimal', 'low', 'medium', 'high', 'xhigh'])
})

test('wrapped configuration errors show their actual reason once and do not remember the rejected choice', async () => {
  const f = fixture()
  f.onApply(async () => { throw Object.assign(new Error('Internal error'), { data: { details: 'thinking effort "max" is not supported by this model (supported: high, xhigh)' } }) })
  const menu = elements(f.tree).find(node => node.type === 'DropdownMenuSub' && node.key === 'shared')
  await elements(menu).find(node => node.type === 'DropdownMenuRadioGroup').props.onValueChange('max')
  assert.deepEqual(f.errors, ['thinking effort "max" is not supported by this model (supported: high, xhigh)'])
  assert.deepEqual(f.saved, {})
})

test('a preference save failure is distinguished from an already applied model change', async () => {
  const f = fixture()
  f.failRemember(new Error('Preferences could not be written'))
  const row = elements(f.tree).find(node => node.props.className === 'composer-menu-model-row' && node.key === 'shared')
  await elements(row).find(node => node.type === 'DropdownMenuItem').props.onClick()
  assert.equal(f.calls[0].kind, 'model')
  assert.deepEqual(f.errorTitles, ['errors.rememberThinking'])
  assert.deepEqual(f.errors, ['Preferences could not be written'])
})
