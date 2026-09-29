import { test } from 'node:test'
import assert from 'node:assert/strict'
import { RELOAD_LIMIT, RELOAD_STABLE_MS, RESET_LIMIT, initialRecoveryState, recordRendererCrash, recoveryAction } from '../src/main/renderer-recovery.ts'

test('a renderer that dies after running for a while is reloaded in place every time', () => {
  let state = initialRecoveryState()
  // 每隔十分钟 OOM 一次：每次都是新的一轮，永远原地重载，而不是白屏
  for (let i = 1; i <= RESET_LIMIT + 3; i++) {
    state = recordRendererCrash(state, i * 10 * 60_000)
    assert.equal(state.crashes, 1)
    assert.equal(recoveryAction(state), 'reload')
  }
})

test('crashing right after each recovery escalates from reload to home page to giving up', () => {
  let state = initialRecoveryState()
  const actions = []
  for (let i = 1; i <= RESET_LIMIT + 2; i++) {
    state = recordRendererCrash(state, i * 1000)
    actions.push(recoveryAction(state))
  }
  assert.deepEqual(actions, [
    ...Array(RELOAD_LIMIT).fill('reload'),
    ...Array(RESET_LIMIT - RELOAD_LIMIT).fill('reset'),
    'stop', 'stop',
  ])
})

test('a quiet period after giving up starts a fresh round', () => {
  let state = initialRecoveryState()
  for (let i = 1; i <= RESET_LIMIT + 1; i++) state = recordRendererCrash(state, i * 1000)
  assert.equal(recoveryAction(state), 'stop')
  // 停手期间用户从托盘唤起又马上崩：还在同一轮里，继续不自动恢复
  state = recordRendererCrash(state, state.lastCrashAt + RELOAD_STABLE_MS)
  assert.equal(recoveryAction(state), 'stop')
  // 安静超过稳定期后再崩：新的一轮，重新原地重载
  state = recordRendererCrash(state, state.lastCrashAt + RELOAD_STABLE_MS + 1)
  assert.equal(state.crashes, 1)
  assert.equal(recoveryAction(state), 'reload')
})
