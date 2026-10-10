/**
 * [INPUT]: 依赖 session-status 的纯函数，不渲染组件。
 * [OUTPUT]: 验证项目折叠时的圆点合成：按紧急程度取最高的一种并统计每种数量，没有圆点时为空。
 * [POS]: 侧栏状态的纯逻辑回归；组件层面的表现由 sidebar-groups.test.ts 覆盖。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { badgeOrder, rollupBadgeStatus } from '../src/features/sessions/session-status.ts'

test('a collapsed project rolls its tasks up to the most urgent dot and counts the rest', () => {
  assert.equal(rollupBadgeStatus([]), null)
  assert.equal(rollupBadgeStatus([null, null]), null, 'tasks without a dot leave the project row clean')
  assert.deepEqual(rollupBadgeStatus(['success', null, 'success']), { status: 'success', counts: { success: 2 } })
  assert.deepEqual(
    rollupBadgeStatus(['success', 'running', 'awaitingApproval', 'error', 'interrupted', 'awaitingInput']),
    { status: 'awaitingApproval', counts: { success: 1, running: 1, awaitingApproval: 1, error: 1, interrupted: 1, awaitingInput: 1 } },
  )
  assert.equal(rollupBadgeStatus(['success', 'running'])?.status, 'running', 'running outranks an unseen result')
  assert.equal(rollupBadgeStatus(['interrupted', 'error'])?.status, 'error', 'an error outranks an interruption')
  // 顺序就是 sessionBadgeStatus 的判定顺序：要你回应的请求、正在执行、还没看过的结果
  assert.deepEqual(badgeOrder, ['awaitingApproval', 'awaitingInput', 'running', 'error', 'interrupted', 'success'])
})
