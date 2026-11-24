/**
 * [INPUT]: 依赖真实 ErrorNotice、复制按钮、中英文文案和隔离 DOM。
 * [OUTPUT]: 验证详情默认收起、原文与完整响应保真、复制成功及失败、旧记录兼容和文本安全渲染。
 * [POS]: 会话错误的交互回归，覆盖模型重试摘要、原文复制与转录恢复。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import * as React from 'react'
import { createInstance } from 'i18next'
import type { ErrorPart } from '@monkeyai/protocol'
import { createSourceLoader } from './helpers/load-source.ts'
import { createMarkdownDom } from './helpers/markdown-dom.ts'
import { UI_TEST_TIMEOUT } from './helpers/timeouts.ts'

test('error details preserve the provider response and copy it without changing the collapsed summary', { timeout: UI_TEST_TIMEOUT }, async t => {
  const dom = createMarkdownDom()
  const { createRoot } = await import('react-dom/client')
  const i18n = createInstance()
  const loader = createSourceLoader({
    'react-i18next': { useTranslation: () => ({ t: i18n.t.bind(i18n), i18n }) },
    '@hugeicons/react': { HugeiconsIcon: () => null },
    '@hugeicons/core-free-icons': {},
    '@monkeyai/ui/components/button': { Button: 'button' },
  })
  const zh = loader.load(loader.source('shared/i18n/locales/zh-CN.ts')).default
  const en = loader.load(loader.source('shared/i18n/locales/en-US.ts')).default
  await i18n.init({ lng: 'zh-CN', resources: { 'zh-CN': { translation: zh }, 'en-US': { translation: en } } })
  const { ErrorNotice } = loader.load(loader.source('features/sessions/ErrorNotice.tsx'))
  const container = document.createElement('div')
  document.body.append(container)
  const root = createRoot(container)
  t.after(async () => { await React.act(async () => root.unmount()); container.remove(); dom.close() })
  let copied: string | undefined
  let rejectCopy = false
  Object.defineProperty(navigator, 'clipboard', { configurable: true, value: { writeText: async (text: string) => {
    if (rejectCopy) throw new Error('clipboard unavailable')
    copied = text
  } } })
  const message = '会话触发限制，请新建会话。<img src=x onerror=alert(1)>'
  const raw = 'API error 502 (Bad Gateway): ' + JSON.stringify({ error: { message: JSON.stringify({ error: { type: 'invalid_request_error', message } }) } }) + '\n'
  const render = async (part: ErrorPart, key = 'notice') => {
    await React.act(async () => root.render(React.createElement(ErrorNotice, { part, key })))
  }
  const click = async (selector: string) => {
    const button = container.querySelector<HTMLButtonElement>(selector)
    assert.ok(button, selector)
    await React.act(async () => button.click())
  }
  await render({ type: 'error', reason: 'upstream_rejected', rawError: raw })
  assert.equal(container.querySelector('.message-error-text')?.textContent, '模型服务拒绝了这次请求，建议切换模型后重试。')
  assert.equal(container.querySelector('.message-error-details'), null)
  assert.equal(container.querySelector('.message-error-toggle')?.getAttribute('aria-expanded'), 'false')
  assert.equal(container.querySelector('[role="alert"]'), null, 'history errors must not be announced as new alerts')
  await click('.message-error-toggle')
  assert.equal(container.querySelector('.message-error-toggle')?.getAttribute('aria-controls'), container.querySelector('.message-error-details')?.id)
  assert.equal(container.querySelector('.message-error-provider')?.textContent, message)
  assert.equal(container.querySelector('pre')?.textContent, raw)
  assert.equal(container.querySelector('img'), null, 'upstream text must not become HTML')
  await click('.tool-copy')
  assert.equal(copied, raw)
  assert.equal(container.querySelector('[role="status"]')?.textContent, zh.tools.copied)
  rejectCopy = true
  await click('.tool-copy')
  assert.equal(container.querySelector('[role="status"]')?.textContent, zh.tools.copyFailed)
  assert.ok(container.querySelector('pre.select-text'), 'copy failure leaves the original selectable')
  await render({ type: 'error', reason: 'upstream_rejected', rawError: raw })
  assert.equal(container.querySelector('.message-error-toggle')?.getAttribute('aria-expanded'), 'true', 'updates preserve expansion')
  await click('.message-error-toggle')
  assert.equal(container.querySelector('.message-error-details'), null)
  await render({ type: 'error', reason: 'upstream_rejected' }, 'legacy')
  assert.equal(container.querySelector('button'), null, 'old runtimes must not show an empty details control')
  await render({ type: 'error', reason: 'unrecognized error' }, 'plain')
  assert.equal(container.querySelector('.message-error-text')?.textContent, 'unrecognized error')
  const reset = 'provider retry limit reached after 5 retries: Post "https://example.test/v1/messages": read tcp 127.0.0.1:1234->127.0.0.1:8080: read: connection reset by peer'
  await render({ type: 'error', reason: reset, rawError: reset }, 'reset')
  assert.equal(container.querySelector('.message-error-text')?.textContent, zh.errors.modelConnectionReset)
  assert.ok(!container.textContent?.includes('127.0.0.1'))
  await click('.message-error-toggle')
  assert.equal(container.querySelector('pre')?.textContent, reset)
  rejectCopy = false
  await click('.tool-copy')
  assert.equal(copied, reset)
  const exhausted = 'provider retry limit reached after 5 retries: API error 429: rate limited'
  await render({ type: 'error', reason: exhausted, rawError: exhausted }, 'retries')
  assert.equal(container.querySelector('.message-error-text')?.textContent, zh.errors.modelRetriesExhausted)
  await React.act(async () => { await i18n.changeLanguage('en-US') })
  await render({ type: 'error', reason: exhausted, rawError: exhausted }, 'english-retries')
  assert.equal(container.querySelector('.message-error-text')?.textContent, en.errors.modelRetriesExhausted)
  await render({ type: 'error', reason: 'upstream_rejected', rawError: raw }, 'english')
  assert.equal(container.querySelector('.message-error-text')?.textContent, en.errors.codes.upstream_rejected)
  assert.equal(container.querySelector('.message-error-toggle')?.getAttribute('aria-label'), 'Show error details')
})
