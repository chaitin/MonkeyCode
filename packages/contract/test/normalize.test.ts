/**
 * [INPUT]: 依赖金样归一器和跨会话的交付服务配置。
 * [OUTPUT]: 验证随机凭据的稳定编号与隔离，不改写原始配置或其他服务的认证头。
 * [POS]: 契约归一边界的独立回归。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
import assert from 'node:assert/strict'
import { test } from 'node:test'
import { Normalizer } from '../src/normalize.ts'

test('delivery credentials keep their reuse and isolation without changing source configurations', () => {
  const n = new Normalizer()
  const first = { name: 'monkey_deliverables', headers: { Authorization: 'Bearer session-one', 'X-Source': 'fixture' }, tool_states: { present_files: true } }
  const second = { ...first, headers: { Authorization: 'Bearer session-two' } }
  const source = structuredClone([first, second])
  assert.deepEqual(n.value([first, second, first]), [
    { ...first, headers: { ...first.headers, Authorization: 'Bearer <delivery-token:1>' } },
    { ...second, headers: { Authorization: 'Bearer <delivery-token:2>' } },
    { ...first, headers: { ...first.headers, Authorization: 'Bearer <delivery-token:1>' } },
  ])
  assert.deepEqual(n.value(first), { ...first, headers: { ...first.headers, Authorization: 'Bearer <delivery-token:1>' } })
  assert.deepEqual([first, second], source)
})

test('normalization keeps unrelated services and malformed delivery authorization visible', () => {
  const input = [
    { name: 'account-connector', headers: { Authorization: 'Bearer session-one' } },
    { name: 'monkey_deliverables', headers: { Authorization: 'Basic session-one' } },
    { name: 'monkey_deliverables', headers: { Authorization: 'Bearer ' } },
    { name: 'monkey_deliverables', headers: { 'X-Source': 'fixture' } },
  ]
  assert.deepEqual(new Normalizer().value(input), input)
})
