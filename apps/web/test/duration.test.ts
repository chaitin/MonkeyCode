/**
 * [INPUT]: 依赖一轮用时的格式化纯函数，显式传入英文界面语言。
 * [OUTPUT]: 验证单位取舍与不足一秒的说法。
 * [POS]: 助手消息用时文案回归；无 DOM 依赖。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { formatDuration } from '../src/features/sessions/duration.ts'

const t = (key: string, options?: { count: number }) => `${key.replace('session.duration.', '')}${options ? `:${options.count}` : ''}`

test('duration keeps the two coarsest units and drops the ones that are zero', () => {
  assert.equal(formatDuration(171_000, t, 'en-US'), 'minutes:2 seconds:51')
  assert.equal(formatDuration(120_400, t, 'en-US'), 'minutes:2')
  assert.equal(formatDuration(51_000, t, 'en-US'), 'seconds:51')
  assert.equal(formatDuration(3_780_000, t, 'en-US'), 'hours:1 minutes:3')
  // 小时级不再报秒
  assert.equal(formatDuration(3_605_000, t, 'en-US'), 'hours:1')
  assert.equal(formatDuration(400, t, 'en-US'), 'underSecond')
  assert.equal(formatDuration(-5, t, 'en-US'), 'underSecond')
})
