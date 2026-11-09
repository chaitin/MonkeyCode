/**
 * [INPUT]: 依赖真实压缩提示、双语文案与隔离 DOM。
 * [OUTPUT]: 验证详情开合、可访问关联、未知与零用量，以及警告不随详情折叠。
 * [POS]: 压缩详情的交互回归，不改动已有压缩回归用例。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import * as React from 'react'
import type { CompactionPart } from '@monkeyai/protocol'
import { createMarkdownDom } from './helpers/markdown-dom.ts'
import { createSourceLoader } from './helpers/load-source.ts'

test('compaction details open and close without hiding the result or target warning', async t => {
  const dom = createMarkdownDom()
  const { createRoot } = await import('react-dom/client')
  const { createInstance } = await import('i18next')
  const i18n = createInstance()
  const loader = createSourceLoader({
    'react-i18next': { useTranslation: () => ({ t: i18n.t.bind(i18n), i18n }) },
    '@hugeicons/react': { HugeiconsIcon: () => null },
    '@hugeicons/core-free-icons': { FileZipIcon: [] },
  })
  const { CompactionNotice } = loader.load(loader.source('features/sessions/CompactionNotice.tsx'))
  const container = document.createElement('div')
  document.body.append(container)
  const root = createRoot(container)
  t.after(async () => { await React.act(async () => root.unmount()); container.remove(); dom.close() })
  for (const language of ['zh-CN', 'en-US']) {
    const resource = loader.load(loader.source('shared/i18n/locales/' + language + '.ts')).default
    await i18n.init({ lng: language, resources: { [language]: { translation: resource } }, interpolation: { escapeValue: false } })
    const part: CompactionPart = { type: 'compaction', kind: 'auto', tokensSaved: 40000, beforeTokens: 110000, afterTokens: 70000, triggerTokens: 102400, targetTokens: 60000, targetReached: false }
    const render = async (value: CompactionPart) => { await React.act(async () => root.render(React.createElement(CompactionNotice, { key: language, part: value }))) }
    await render(part)
    const button = container.querySelector<HTMLButtonElement>('.message-compaction-toggle')!
    assert.equal(button.getAttribute('aria-expanded'), 'false')
    assert.equal(container.querySelector('.message-compaction-details'), null)
    await React.act(async () => button.click())
    assert.equal(button.getAttribute('aria-expanded'), 'true')
    const details = document.getElementById(button.getAttribute('aria-controls')!)!
    assert.equal(details.classList.contains('message-compaction-details'), true)
    assert.deepEqual([...details.querySelectorAll('dd')].map(value => value.textContent), ['110,000 tokens', '70,000 tokens', '102,400 tokens', '60,000 tokens'])
    assert.match(container.querySelector('.message-compaction-warning')!.textContent!, /70,000.*60,000/)
    await React.act(async () => button.click())
    assert.equal(button.getAttribute('aria-expanded'), 'false')
    assert.equal(container.querySelector('.message-compaction-details'), null)
    assert.match(container.textContent!, /40,000/)
    assert.ok(container.querySelector('.message-compaction-warning'))
    await render({ type: 'compaction', kind: 'manual', beforeTokens: 0 })
    await React.act(async () => container.querySelector<HTMLButtonElement>('button')!.click())
    assert.deepEqual([...container.querySelectorAll('dd')].map(value => value.textContent), ['0 tokens'])
    await render({ ...part, status: 'in_progress' })
    assert.equal(container.querySelector('button'), null)
    assert.equal(container.querySelector('.message-compaction-details'), null)
    assert.equal(container.querySelector('.message-compaction-warning'), null)
    assert.doesNotMatch(container.textContent!, /110,000|40,000/)
  }
})
