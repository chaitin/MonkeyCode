/**
 * [INPUT]: 依赖 session-status 的纯函数，不渲染组件。
 * [OUTPUT]: 验证保留画布不覆盖已确认专家身份，验证项目折叠时的提醒汇总：按紧急程度取最高的一种并统计每种数量，没有提醒时为空。
 * [POS]: 侧栏状态的纯逻辑回归；组件层面的表现由 sidebar-groups.test.ts 覆盖。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { badgeOrder, rollupBadgeStatus, isDesignExecutor } from '../src/features/sessions/session-status.ts'

test('a collapsed project rolls its tasks up to the highest priority reminder and counts the rest', () => {
  assert.equal(rollupBadgeStatus([]), null)
  assert.equal(rollupBadgeStatus([null, null]), null, 'tasks without a reminder leave the project row clean')
  assert.deepEqual(rollupBadgeStatus(['success', null, 'success']), { status: 'success', counts: { success: 2 } })
  assert.deepEqual(
    rollupBadgeStatus(['success', 'awaitingApproval', 'error', 'awaitingInput', 'awaitingApproval']),
    { status: 'awaitingApproval', counts: { success: 1, awaitingApproval: 2, error: 1, awaitingInput: 1 } },
  )
  assert.equal(rollupBadgeStatus(['success', 'awaitingInput'])?.status, 'awaitingInput', 'pending input outranks an unread result')
  assert.equal(rollupBadgeStatus(['success', 'error'])?.status, 'error', 'an unread error outranks completion')
  // 顺序就是 sessionBadgeStatus 的判定顺序：待确认、待回复、未读出错、未读完成
  assert.deepEqual(badgeOrder, ['awaitingApproval', 'awaitingInput', 'error', 'success'])
})

test('design execution follows the confirmed expert rather than the retained canvas', () => {
  const design = {} as NonNullable<import('../src/features/sessions/types').SessionSummary['design']>
  assert.equal(isDesignExecutor({ expertId: 'monkeyai-design' }), true)
  assert.equal(isDesignExecutor({ expertId: '', design }), false)
  assert.equal(isDesignExecutor({ expertId: 'writer', design }), false)
  assert.equal(isDesignExecutor({ configurationRevision: 3, design }), false)
  assert.equal(isDesignExecutor({ design }), true, '旧记录仍只读')
  assert.equal(isDesignExecutor({ configurationRevision: 0, design }), true, '历史投影为旧记录补零时仍保留只读边界')
  assert.equal(isDesignExecutor({}), false)
})
