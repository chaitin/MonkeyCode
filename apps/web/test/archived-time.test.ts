/**
 * [INPUT]: 依赖归档列表时间函数。
 * [OUTPUT]: 验证一小时内、一天内、今年和跨年的文案档位，以及空时间和无效时间不编造。
 * [POS]: 侧栏归档行时间的行为回归。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { archivedListTime, archivedListTimeLabel } from '../src/app/shell/archived-time.ts'

const now = Date.parse('2026-10-30T16:50:00+08:00')
const t = (key: string, values: Record<string, unknown> = {}) => {
  const pairs = Object.entries(values).map(([name, value]) => `${name}=${String(value)}`)
  return pairs.length ? `${key} ${pairs.join(' ')}` : key
}

test('archived list time uses minutes, hours, month-day, then year', () => {
  assert.deepEqual(archivedListTime(new Date(now - 20_000).toISOString(), now), { kind: 'just' })
  assert.deepEqual(archivedListTime(new Date(now - 5 * 60_000).toISOString(), now), { kind: 'minutes', count: 5 })
  assert.deepEqual(archivedListTime(new Date(now - 5 * 60 * 60_000).toISOString(), now), { kind: 'hours', count: 5 })
  assert.deepEqual(archivedListTime('2026-09-23T08:00:00+08:00', now), { kind: 'date', month: 9, day: 23 })
  assert.deepEqual(archivedListTime('2025-09-23T08:00:00+08:00', now), { kind: 'yearDate', year: 2025, month: 9, day: 23 })
  assert.equal(archivedListTime(undefined, now), null)
  assert.equal(archivedListTime('not-a-date', now), null)
  assert.equal(archivedListTime(new Date(now + 60_000).toISOString(), now)?.kind, 'just')
})

test('archived list time label follows the translation key for each band', () => {
  assert.equal(archivedListTimeLabel(new Date(now - 5 * 60 * 60_000).toISOString(), t, now), 'nav.archivedHours count=5')
  assert.equal(archivedListTimeLabel('2026-09-23T08:00:00+08:00', t, now), 'nav.archivedDate month=9 day=23')
})
