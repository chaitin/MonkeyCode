/**
 * [INPUT]: 依赖协议方法表与真实 runtime。
 * [OUTPUT]: 验证每个方法的实现与参数拒绝。
 * [POS]: 跨进程方法表契约回归。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { methodContract } from '@monkeyai/protocol'
import { expectGolden } from '../src/golden.ts'
import { client, errorShape, scenario } from '../src/harness.ts'
import type { Wire } from '../src/wire.ts'

// 方法表里每个客户端发起的方法都要有实现：空参数与非对象参数各调一次，记下成功还是以什么原因拒绝。
// 有副作用的几个（退出登录、重启引擎）放到最后。能力专用的方法再以能力进程身份调一次。

const LAST = ['_monkeyai/runtime/restart', '_monkeyai/auth/logout']

async function outcome(wire: Wire, method: string, params: unknown): Promise<unknown> {
  const result = await wire.call(method, params)
  return 'error' in result ? errorShape(result.error) : 'ok'
}

test('every client→runtime method in the table answers, and rejects malformed params with a reason', { timeout: 120_000 }, async (t) => {
  const { rt, n } = await scenario(t)
  const page = await client(rt)
  const capability = await client(rt, { capability: true })
  const methods = methodContract().filter((method) => method.direction === 'client→runtime').map((method) => method.name)
  methods.sort((a, b) => Number(LAST.includes(a)) - Number(LAST.includes(b)) || LAST.indexOf(a) - LAST.indexOf(b))
  const table: Record<string, unknown> = {}
  for (const method of methods) {
    const notObject = await outcome(page, method, 12345)
    const empty = await outcome(page, method, {})
    assert.notDeepEqual(empty, { code: -32601 }, `${method} is not implemented`)
    table[method] = { notObject, empty }
  }
  table['_monkeyai/gateway/image-model as a capability'] = await outcome(capability, '_monkeyai/gateway/image-model', {})
  table['_monkeyai/gateway/video-model as a capability'] = await outcome(capability, '_monkeyai/gateway/video-model', {})
  table['unknown _monkeyai method'] = await outcome(page, '_monkeyai/not/a/method', {})
  expectGolden('conformance', n.value(table))
})
