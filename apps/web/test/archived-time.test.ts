/**
 * [INPUT]: 依赖归档列表时间函数，以查看者本地日期构造归档时间戳。
 * [OUTPUT]: 验证归档时间分档、十种语言的日期顺序与相对时间，以及空时间和无效时间的展示。
 * [POS]: 侧栏归档行时间的行为回归。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { DESKTOP_LOCALES } from '../../../packages/protocol/src/desktop-locale.ts'
import { archivedListTime, archivedListTimeLabel } from '../src/app/shell/archived-time.ts'

const now = new Date(2026, 9, 30, 16, 50).getTime()
const thisYear = new Date(2026, 8, 23, 0, 15).toISOString()
const lastYear = new Date(2025, 11, 31, 23, 45).toISOString()
const t = (key: string) => key

test('archived list time uses minutes, hours, month-day, then year', () => {
  assert.deepEqual(archivedListTime(new Date(now - 20_000).toISOString(), now), { kind: 'just' })
  assert.deepEqual(archivedListTime(new Date(now - 5 * 60_000).toISOString(), now), { kind: 'minutes', count: 5 })
  assert.deepEqual(archivedListTime(new Date(now - 5 * 60 * 60_000).toISOString(), now), { kind: 'hours', count: 5 })
  assert.deepEqual(archivedListTime(thisYear, now), { kind: 'date', month: 9, day: 23 })
  assert.deepEqual(archivedListTime(lastYear, now), { kind: 'yearDate', year: 2025, month: 12, day: 31 })
  assert.equal(archivedListTime(undefined, now), null)
  assert.equal(archivedListTime('not-a-date', now), null)
  assert.equal(archivedListTime(new Date(now + 60_000).toISOString(), now)?.kind, 'just')
})

test('归档时间使用当前窗口语言的日期顺序、数字和复数', () => {
  for (const { value } of DESKTOP_LOCALES) {
    const show = (iso: string) => archivedListTimeLabel(iso, t, value, now)
    assert.equal(show(''), null)
    assert.equal(show(new Date(now).toISOString()), 'nav.archivedJustNow')
    const relative = new Intl.RelativeTimeFormat(value, { style: 'narrow' })
    for (const minutes of [1, 2, 5, 11, 22]) {
      assert.equal(show(new Date(now - minutes * 60_000).toISOString()), relative.format(-minutes, 'minute'))
    }
    assert.equal(show(new Date(now - 2 * 3_600_000).toISOString()), relative.format(-2, 'hour'))
    assert.equal(show(thisYear), new Date(thisYear).toLocaleDateString(value, { month: 'short', day: 'numeric' }))
    assert.equal(show(lastYear), new Date(lastYear).toLocaleDateString(value, { year: 'numeric', month: 'short', day: 'numeric' }))
  }
})
