/**
 * [INPUT]: 依赖真实模型目录条目、协议类型、服务端渲染和隔离 DOM。
 * [OUTPUT]: 验证型号与品牌来自真实调用标识、上下文不取近似值、能力按类型隔离、积分按归属展示。
 * [POS]: 模型信息层级的回归；编辑权限、详情读取与布局节点稳定性由 settings-editors 覆盖。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
import { after, test } from 'node:test'
import assert from 'node:assert/strict'
import { createRequire } from 'node:module'
import * as React from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { DESKTOP_LOCALES } from '@monkeyai/host-bridge'
import type { ModelListing, ResourceCategory } from '@monkeyai/protocol'
import { createSourceLoader, fakeTranslation } from './helpers/load-source.ts'

const { JSDOM } = createRequire(import.meta.url)('jsdom')
const dom = new JSDOM('<!doctype html><html><body></body></html>')
after(() => dom.window.close())
let language = 'en-US'
const loader = createSourceLoader({
  'react-i18next': { useTranslation: () => fakeTranslation(language).useTranslation() },
  '@hugeicons/react': { HugeiconsIcon: () => null }, '@hugeicons/core-free-icons': {},
  '../ResourceList': { ResourceOwner: ({ user }: { user: { name: string } }) => React.createElement('span', null, user.name) },
})
const { ModelCatalogItem } = loader.load(loader.source('pages/settings/sections/ModelCatalogItem.tsx'))
const base: ModelListing = { id: 'resource', model: 'deepseek-flash@resource', display_name: 'Claude alias', protocol: 'anthropic', ownership_type: 'system', source: 'system', user: { id: 'author', name: 'Creator' }, context_window_tokens: 200000, max_output_tokens: 8192, supports_vision: true, credit_multiplier: 1, ready: true }
function render(patch: Partial<ModelListing> = {}, category: ResourceCategory = 'team'): HTMLElement {
  const node = dom.window.document.createElement('div')
  node.innerHTML = renderToStaticMarkup(React.createElement(ModelCatalogItem, { model: { ...base, ...patch }, category, onOpen() {} }))
  return node
}

test('model identity uses the upstream model instead of the alias or API protocol', () => {
  const item = render()
  assert.equal(item.querySelector('h3')!.textContent, 'Claude alias')
  assert.equal(item.querySelector('.model-resource-upstream')!.textContent, 'deepseek-flash')
  assert.equal(item.querySelector('[data-brand]')!.getAttribute('data-brand'), 'DeepSeek')
  assert.doesNotMatch(item.textContent!, /Anthropic|@resource/)
  assert.equal(render({ model: 'resource' }).querySelector('[data-brand]'), null, 'a missing upstream model must not infer a brand from an editable alias')
  assert.equal(render({ model: 'resource' }).querySelector('.model-resource-upstream'), null, 'resource IDs are not model IDs')
  assert.equal(render({ display_name: 'deepseek-flash' }).querySelector('.model-resource-upstream'), null, 'identical names are not repeated')
})

test('context abbreviations remain exact and full limits remain accessible', () => {
  for (const { value: locale } of DESKTOP_LOCALES) {
    language = locale
    for (const tokens of [200000, 1000000, 128512, 12345000]) {
      const context = render({ context_window_tokens: tokens }).querySelector('.model-resource-context')!
      const full = tokens.toLocaleString(locale)
      const compact = tokens % 1000 ? full : tokens.toLocaleString(locale, { notation: 'compact', maximumSignificantDigits: 21 })
      assert.ok(context.textContent!.includes(`size=${compact}`))
      assert.ok(context.getAttribute('aria-label')!.includes(`size=${full}`))
    }
    const rate = render({ credit_multiplier: 0.125 }).querySelector('.model-resource-rate')!
    assert.ok(rate.textContent!.includes((0.125).toLocaleString(locale)))
  }
  language = 'en-US'
  assert.equal(render({ context_window_tokens: 0 }).querySelector('.model-resource-context'), null)
  assert.equal(render({ context_window_tokens: NaN }).querySelector('.model-resource-context'), null)
})

test('image, video and unknown types do not inherit chat capabilities', () => {
  for (const [kind, protocol] of [['image', 'image_generation'], ['video', 'video_generation'], ['speech', 'speech_synthesis'], ['text', 'future_chat']] as const) {
    const item = render({ kind, protocol, supports_vision: true })
    assert.equal(item.querySelector('.model-resource-context'), null)
    assert.equal(item.querySelector('.model-resource-vision'), null)
    assert.doesNotMatch(item.querySelector('.model-resource-kind')!.textContent!, /catalog.chat/)
  }
  assert.ok(render().querySelector('.model-resource-vision'))
  assert.equal(render({ supports_vision: false }).querySelector('.model-resource-vision'), null)
  assert.ok(render({ ready: false }).querySelector('.model-resource-unavailable'))
})

test('only team models show valid credit multipliers, including the baseline rate', () => {
  for (const value of [0, 0.5, 1, 3]) assert.match(render({ credit_multiplier: value }).querySelector('.model-resource-rate')!.textContent!, new RegExp(`value=${value}`))
  for (const value of [NaN, -1, Infinity]) assert.equal(render({ credit_multiplier: value }).querySelector('.model-resource-rate'), null)
  for (const category of ['mine', 'shared'] as const) assert.equal(render({ credit_multiplier: 3 }, category).querySelector('.model-resource-rate'), null)
})


test('video model details describe video generation instead of unsupported models', () => {
  const { modelKindUsage } = loader.load(loader.source('features/settings/resources.ts'))
  assert.equal(modelKindUsage('video', (key: string) => key), 'settings.models.usages.video')
  assert.equal(modelKindUsage('speech', (key: string) => key), 'settings.models.usages.other')
})
