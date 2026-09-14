import { test } from 'node:test'
import assert from 'node:assert/strict'
import { isActive, newLiveSession, setPhase } from './live-session.ts'
import type { StoredSession } from '../store/sessions.ts'

// 会话阶段是运行期状态的唯一真相：合法转换沿状态机走，非法转换直接暴露。

const stored = { id: 'session', cwd: '/tmp', mode: 'auto', status: 'created', createdAt: 'now', updatedAt: 'now' } as unknown as StoredSession

test('sessions start inactive and only ready/running count as active in the engine', () => {
  const s = newLiveSession(stored)
  assert.equal(s.phase, 'created')
  assert.equal(isActive(s), false)
  setPhase(s, 'activating')
  assert.equal(isActive(s), false)
  setPhase(s, 'ready')
  assert.equal(isActive(s), true)
  setPhase(s, 'running')
  assert.equal(isActive(s), true)
  setPhase(s, 'ready')
  setPhase(s, 'created')
  assert.equal(isActive(s), false)
  assert.equal(newLiveSession(stored, 'ready').phase, 'ready')
})

test('illegal transitions throw and closing is terminal', () => {
  const s = newLiveSession(stored)
  assert.throws(() => setPhase(s, 'running'), /illegal phase transition created -> running/)
  setPhase(s, 'activating')
  assert.throws(() => setPhase(s, 'running'), /activating -> running/)
  setPhase(s, 'ready')
  setPhase(s, 'closing')
  for (const next of ['created', 'activating', 'ready', 'running'] as const) assert.throws(() => setPhase(s, next), /closing ->/)
  // 同阶段重复设置不算转换
  setPhase(s, 'closing')
  assert.equal(s.phase, 'closing')
})

test('illegal transitions only throw in strict mode; production logs and continues', (t) => {
  const previous = process.env.MONKEYAI_STRICT_PHASES
  t.after(() => {
    if (previous === undefined) delete process.env.MONKEYAI_STRICT_PHASES
    else process.env.MONKEYAI_STRICT_PHASES = previous
  })
  const s = newLiveSession({ id: 'lenient', cwd: '/w', mode: 'auto', status: 'created', createdAt: '', updatedAt: '' } as never)
  process.env.MONKEYAI_STRICT_PHASES = '0'
  const logged: string[] = []
  setPhase(s, 'running', (line) => logged.push(line))
  assert.equal(s.phase, 'running', 'production follows the requested phase instead of crashing')
  assert.match(logged.join('\n'), /session lenient: illegal phase transition created -> running/)
  process.env.MONKEYAI_STRICT_PHASES = '1'
  assert.throws(() => setPhase(s, 'activating'), /illegal phase transition running -> activating/)
})
