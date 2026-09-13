import { test } from 'node:test'
import assert from 'node:assert/strict'
import { RESTART_COOLDOWN_MS, RESTART_FAILURE_LIMIT, initialRestartState, isCircuitOpen, recordReady, recordUnexpectedExit, restartBackoffMs, restartDelayMs } from '../src/main/restart-policy.ts'

test('backoff doubles from one second and caps at thirty seconds', () => {
  assert.deepEqual([0, 1, 2, 3, 4, 5, 6, 10].map(restartBackoffMs), [0, 1000, 2000, 4000, 8000, 16000, 30000, 30000])
})

test('a healthy runtime restarts immediately; each unexpected exit waits longer, and ready resets the count', () => {
  let state = initialRestartState()
  assert.equal(restartDelayMs(state, 0), 0)
  state = recordUnexpectedExit(state, 1000)
  assert.equal(restartDelayMs(state, 1000), 1000)
  assert.equal(restartDelayMs(state, 1600), 400)
  assert.equal(restartDelayMs(state, 5000), 0, 'time already spent since the exit counts toward the delay')
  state = recordUnexpectedExit(state, 5000)
  assert.equal(restartDelayMs(state, 5000), 2000)
  state = recordReady()
  assert.equal(state.failures, 0)
  assert.equal(restartDelayMs(state, 5000), 0)
})

test('failures below the limit back off without tripping the circuit', () => {
  let state = initialRestartState()
  for (let i = 1; i < RESTART_FAILURE_LIMIT; i++) state = recordUnexpectedExit(state, i * 1000)
  assert.equal(isCircuitOpen(state, 4000), false)
  assert.equal(restartDelayMs(state, 4000), 8000)
})

test('five consecutive failures open the circuit for a minute, then allow exactly one more attempt', () => {
  let state = initialRestartState()
  let now = 0
  for (let i = 0; i < RESTART_FAILURE_LIMIT; i++) { now += 100; state = recordUnexpectedExit(state, now) }
  assert.equal(isCircuitOpen(state, now), true)
  assert.equal(restartDelayMs(state, now), null)
  assert.equal(restartDelayMs(state, now + RESTART_COOLDOWN_MS - 1), null)
  assert.equal(isCircuitOpen(state, now + RESTART_COOLDOWN_MS), false)
  assert.equal(restartDelayMs(state, now + RESTART_COOLDOWN_MS), 0, 'the cooldown already exceeds every backoff step')
  state = recordUnexpectedExit(state, now + RESTART_COOLDOWN_MS + 50)
  assert.equal(restartDelayMs(state, now + RESTART_COOLDOWN_MS + 60), null, 'another failure after the cooldown trips the circuit again')
  assert.equal(isCircuitOpen(recordReady(), now + RESTART_COOLDOWN_MS + 60), false)
})
