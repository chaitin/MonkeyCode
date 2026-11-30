/**
 * [INPUT]: 真实目标设置组件、设置导航与隔离的执行设备配置。
 * [OUTPUT]: 验证中英文目标命名与输入框模式标签、2 亿 Token 系统默认值与已保存自定义预算展示、回显、保存、清除、整数校验、保存失败保留输入与不可用状态。
 * [POS]: 目标设置表单回归，不连接模型。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
import { after, test, type TestContext } from 'node:test'
import assert from 'node:assert/strict'
import * as React from 'react'
import zhCN from '../src/shared/i18n/locales/zh-CN.ts'
import jaJP from '../src/shared/i18n/locales/ja-JP.ts'
import enUS from '../src/shared/i18n/locales/en-US.ts'
import { createMarkdownDom } from './helpers/markdown-dom.ts'
import { createSourceLoader, fakeTranslation } from './helpers/load-source.ts'

const dom = createMarkdownDom()
const { createRoot } = await import('react-dom/client')
after(() => dom.close())

async function fixture(t: TestContext, budget: number | null = 200_000_000, language = 'zh-CN') {
  const requests: { default_token_budget: number | null }[] = []
  const errors: unknown[] = []
  let fail = false
  const state = {
    config: { goals: { default_token_budget: budget } } as { goals: { default_token_budget: number | null } } | null,
    loading: false, error: null as string | null,
    saveGoals: async (preferences: { default_token_budget: number | null }) => {
      requests.push(preferences)
      if (fail) throw new Error('save_failed')
      state.config = { goals: { default_token_budget: preferences.default_token_budget ?? 200_000_000 } }
    },
  }
  const useSettings = Object.assign((select: (value: typeof state) => unknown) => select(state), { getState: () => state })
  const loader = createSourceLoader({
    'react-i18next': fakeTranslation(language),
    '@hugeicons/core-free-icons': {},
    'sonner': { toast: { error: (error: unknown) => errors.push(error) } },
    '@monkeyai/ui/components/button': { Button: (props: any) => React.createElement('button', props) },
    '@monkeyai/ui/components/input': { Input: ({ onChange, ...props }: any) => React.createElement('input', { ...props, onInput: onChange }) },
    '@/features/settings/store': { useSettings },
    '@/shared/errors': { errorMessage: (error: Error | string) => typeof error === 'string' ? error : error.message },
    '../shared': { useSettingsData: () => state, SectionLoading: () => React.createElement('span', { role: 'status' }, 'loading') },
  })
  const { GoalsSection } = loader.load(loader.source('pages/settings/sections/GoalsSection.tsx'))
  const { SETTINGS_SECTIONS } = loader.load(loader.source('features/settings/sections.ts'))
  assert.ok(SETTINGS_SECTIONS.some((section: { id: string }) => section.id === 'goals'))
  const container = document.createElement('div')
  document.body.append(container)
  const root = createRoot(container)
  const refresh = async () => React.act(async () => root.render(React.createElement(GoalsSection)))
  t.after(async () => { await React.act(async () => root.unmount()); container.remove() })
  await refresh()
  const input = () => container.querySelector<HTMLInputElement>('input')!
  const button = () => container.querySelector<HTMLButtonElement>('button')!
  const change = async (value: string) => React.act(async () => {
    input().value = value
    input().dispatchEvent(new window.Event('input', { bubbles: true }))
  })
  const submit = async () => {
    await React.act(async () => container.querySelector('form')!.dispatchEvent(new window.Event('submit', { bubbles: true, cancelable: true })))
    await refresh()
  }
  return { container, requests, errors, state, input, button, change, submit, refresh, fail: () => { fail = true } }
}

test('目标入口与设置分区统一使用简名，中英文不再显示持续目标', () => {
  assert.equal(zhCN.goal.label, '目标')
  assert.equal(zhCN.goal.start, '设为目标')
  assert.equal(zhCN.goal.mode, '目标模式')
  assert.equal(zhCN.settings.sections.goals, '目标')
  assert.equal(jaJP.goal.label, '目標')
  assert.equal(jaJP.goal.label, jaJP.settings.sections.goals)
  assert.equal(enUS.goal.label, 'Goal')
  assert.equal(enUS.goal.start, 'Set a goal')
  assert.equal(enUS.goal.mode, 'Goal')
  assert.equal(enUS.settings.sections.goals, 'Goals')
  assert.doesNotMatch(JSON.stringify([zhCN.goal, zhCN.settings.goals]), /持续目标/)
  assert.doesNotMatch(JSON.stringify([enUS.goal, enUS.settings.goals]), /persistent goal/i)
})

test('未自定义时展示 2 亿 Token 系统预算，不自行写入配置', async t => {
  const f = await fixture(t)
  assert.equal(f.container.querySelector('[role="status"]')?.textContent, 'settings.goals.currentBudget budget=200,000,000')
  assert.equal(f.input().value, '200000000')
  assert.equal(f.button().disabled, true)
  assert.deepEqual(f.requests, [])
})

test('当前默认预算展示完整数量，草稿不覆盖已保存值', async t => {
  const f = await fixture(t, 1_234_567)
  const summary = () => f.container.querySelector('[role="status"]')?.textContent
  assert.equal(summary(), 'settings.goals.currentBudget budget=1,234,567')
  await f.change('75000')
  assert.equal(summary(), 'settings.goals.currentBudget budget=1,234,567')
  await f.submit()
  assert.equal(summary(), 'settings.goals.currentBudget budget=75,000')
  await f.change('')
  await f.submit()
  assert.equal(summary(), 'settings.goals.currentBudget budget=200,000,000')
  assert.equal(f.input().value, '200000000')
  assert.equal(f.button().disabled, true)
})

test('目标默认预算回显，保存后新值生效，留空恢复系统默认预算且不需要重启', async t => {
  const f = await fixture(t, 50_000)
  assert.equal(f.input().value, '50000')
  assert.equal(f.button().disabled, true)
  await f.change('75000')
  assert.equal(f.button().disabled, false)
  await f.submit()
  assert.deepEqual(f.requests, [{ default_token_budget: 75_000 }])
  assert.equal(f.input().value, '75000')
  assert.equal(f.button().disabled, true)
  await f.change('')
  await f.submit()
  assert.deepEqual(f.requests.at(-1), { default_token_budget: null })
  assert.equal(f.input().value, '200000000')
  assert.deepEqual(f.errors, [])
})

test('本地数字保存为同一整数，切回表单后用当前语言回显', async t => {
  for (const [locale, digits] of [['ar', '٧٥٠٠٠'], ['ar', '۷۵۰۰۰'], ['ja-JP', '７５０００']]) {
    const f = await fixture(t, 50_000, locale)
    await f.change(digits)
    assert.equal(f.button().disabled, false, digits)
    assert.equal(f.input().value, digits)
    await f.submit()
    assert.deepEqual(f.requests, [{ default_token_budget: 75_000 }])
    assert.equal(f.input().value, (75000).toLocaleString(locale, { useGrouping: false }))
    assert.equal(f.button().disabled, true)
  }
})

test('默认预算拒绝零、负数、小数、科学计数法和非安全整数', async t => {
  const f = await fixture(t)
  for (const value of ['0', '-1', '1.5', '1e3', 'abc', '9007199254740992', '١٫٥', '１２．３', '1²', '١e٣', '٠', '９００７１９９２５４７４０９９２']) {
    await f.change(value)
    assert.equal(f.input().getAttribute('aria-invalid'), 'true', value)
    assert.equal(f.button().disabled, true, value)
    await f.submit()
  }
  assert.equal(f.requests.length, 0)
  await f.change('1')
  assert.equal(f.button().disabled, false)
})

test('保存失败保留预算草稿，配置加载失败不显示可写的无限预算', async t => {
  const f = await fixture(t, 50_000)
  f.fail()
  await f.change('75000')
  await f.submit()
  assert.equal(f.input().value, '75000')
  assert.equal(f.state.config?.goals.default_token_budget, 50_000)
  assert.equal(f.container.querySelector('[role="status"]')?.textContent, 'settings.goals.currentBudget budget=50,000')
  assert.deepEqual(f.errors, ['save_failed'])
  f.state.config = null
  f.state.error = 'read_failed'
  await f.refresh()
  assert.equal(f.container.querySelector('input'), null)
  assert.equal(f.container.querySelector('[role="alert"]')?.textContent, 'read_failed')
})
