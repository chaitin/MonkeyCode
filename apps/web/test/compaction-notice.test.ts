/**
 * [INPUT]: 依赖 CompactionNotice、真实中文文案、react-i18next 替身与服务端渲染。
 * [OUTPUT]: 验证压缩记录一行就能看到结论与释放量：各种种类各自的结论、进行中/失败/跳过不带规模、没有规模时不显示详情入口、有规模时详情收在展开里且释放量与触发阈值不在折叠前重复、仍高于目标在折叠时也用警示色明说；并核对新旧中英文案里结论都是“已压缩”。
 * [POS]: 压缩信息可见性回归；用户反馈看不到压缩信息时先看这里，防止结论被隐藏或被裁掉。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import * as React from 'react'
import { createSourceLoader, fakeTranslation } from './helpers/load-source.ts'

const loader = createSourceLoader({
  'react-i18next': fakeTranslation(),
  '@hugeicons/react': { HugeiconsIcon: ({ className }: { className?: string }) => React.createElement('svg', { className }) },
  '@hugeicons/core-free-icons': { FileZipIcon: [], ArrowRight01Icon: [] },
})
const { compactionLabel, CompactionNotice } = loader.load(loader.source('features/sessions/CompactionNotice.tsx'))
const render = async (part: Record<string, unknown>) => {
  const { renderToStaticMarkup } = await import('react-dom/server')
  return renderToStaticMarkup(React.createElement(CompactionNotice, { part: { type: 'compaction', ...part } }))
}

test('each compaction kind maps to its own conclusion, including overflow after local truncation', () => {
  assert.equal(compactionLabel('manual'), 'manual')
  assert.equal(compactionLabel('auto'), 'auto')
  assert.equal(compactionLabel('context_overflow'), 'overflow')
  assert.equal(compactionLabel('context_overflow_local'), 'overflow')
  assert.equal(compactionLabel('local_fallback'), 'fallback')
})

test('the result line shows the conclusion and the freed amount, and hides the details until asked', async () => {
  const html = await render({ kind: 'auto', tokensSaved: 40000, beforeTokens: 110000, afterTokens: 70000, triggerTokens: 102400, targetTokens: 60000, targetReached: true })
  assert.match(html, /session.compaction.auto/)
  assert.match(html, /tokens=40,000/)
  assert.doesNotMatch(html, /message-compaction-details/, 'details stay collapsed')
  assert.doesNotMatch(html, /110,000|102,400|70,000/, 'collapsed line does not repeat the scale')
  assert.match(html, /aria-expanded="false"/)
  assert.match(html, /message-compaction-toggle/)
  assert.match(html, /data-kind="auto"/)
})

test('starting, failed and skipped records say what happened without inventing numbers or a details toggle', async () => {
  for (const [status, text] of [['failed', /session.compaction.failed/], ['skipped', /session.compaction.skipped/], ['in_progress', /session.compaction.starting/], ['cancelled', /session.compaction.cancelled/]] as const) {
    const html = await render({ kind: 'auto', status, tokensSaved: 500, beforeTokens: 118000, triggerTokens: 102400 })
    assert.match(html, text)
    assert.doesNotMatch(html, /message-compaction-toggle|500|118,000|102,400/, status + ' carries no scale')
  }
})

test('missing the target still warns while collapsed and lists the scale once expanded', async () => {
  const html = await render({ kind: 'auto', tokensSaved: 1000, beforeTokens: 110000, afterTokens: 70000, triggerTokens: 102400, targetTokens: 60000, targetReached: false })
  assert.match(html, /message-compaction-warning/)
  assert.match(html, /tokens=70,000 target=60,000/)
  assert.match(html, /aria-expanded="false"/)
})

test('both locales say the context was compacted instead of something users cannot tell from a no-op', () => {
  for (const locale of ['zh-CN', 'en-US']) {
    const resource = loader.load(loader.source(`shared/i18n/locales/${locale}.ts`)).default as { session: { compaction: Record<string, unknown> } }
    const compaction = resource.session.compaction as Record<string, string>
    assert.ok(compaction.manual && compaction.auto && compaction.overflow && compaction.fallback, locale + ' keeps every conclusion')
    assert.match(compaction.manual!, locale === 'zh-CN' ? /已压缩/ : /compacted/)
    assert.match(compaction.auto!, locale === 'zh-CN' ? /已压缩/ : /compacted/)
    assert.equal(compaction.scale, undefined, locale + ' no longer ships the unused scale sentence')
    assert.equal((compaction.detail as unknown as Record<string, string>).expandShort, locale === 'zh-CN' ? '详情' : 'Details')
  }
})
