/**
 * [INPUT]: 依赖设计资源传输与可控 ACP 请求。
 * [OUTPUT]: 验证 token 过期、签发被拒后清除旧 token、账号切换、在途结果隔离和缓存命中静默；状态日志不含凭据。
 * [POS]: 设计资源凭据缓存回归；不连接真实 runtime 或 hub。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
import assert from 'node:assert/strict'
import test from 'node:test'
import { createDesignTransport } from '../src/catalog/transport.ts'

test('缓存的 token 已过期时不再拿来重试', async () => {
  let calls = 0
  const transport = createDesignTransport({
    request: async <T>(method: string): Promise<T> => {
      calls += 1
      // 第一次拿到一把已经过期的 token：它会进缓存，但后续刷新失败时不能再用。
      if (calls === 1) return { token: 'expired', expires_at: '2000-01-01T00:00:00Z' } as T
      throw new Error(`unexpected ${method}`)
    },
    endpoint: () => null,
    note: () => {},
  })
  const first = await transport.token('respub', false)
  assert.equal(first.token, 'expired')
  await assert.rejects(transport.token('respub', true), /unexpected/)
})

for (const reason of ['design_forbidden', 'design_unauthorized']) {
  test(`签发被拒（${reason}）后丢弃仍有效的旧 token`, async () => {
    let calls = 0
    const denied = Object.assign(new Error('Invalid request'), { data: { reason } })
    const transport = createDesignTransport({
      request: async <T>(): Promise<T> => {
        if (++calls === 1) return { token: 'previous', expires_at: '2030-01-01T00:00:00Z' } as T
        throw denied
      },
      endpoint: () => null,
    })
    await transport.token('respub')
    for (const refresh of [true, false]) await assert.rejects(transport.token('respub', refresh), err => err === denied)
    assert.equal(calls, 3)
  })
}

test('切换账号后 reset 清空进程内的 token 缓存，下次重新签发', async () => {
  let calls = 0
  const transport = createDesignTransport({
    request: async <T>(): Promise<T> => {
      calls += 1
      return { token: `token-${calls}`, expires_at: '2030-01-01T00:00:00Z' } as T
    },
    endpoint: () => null,
    note: () => {},
  })
  assert.equal((await transport.token('respub', false)).token, 'token-1')
  assert.equal((await transport.token('respub', false)).token, 'token-1')
  assert.equal(calls, 1)
  transport.reset?.()
  assert.equal((await transport.token('respub', false)).token, 'token-2')
  assert.equal(calls, 2)
})

test('切换账号时在途的旧身份 token 不写入缓存', async () => {
  let release: (() => void) | undefined
  const gate = new Promise<void>((resolve) => { release = resolve })
  let calls = 0
  const transport = createDesignTransport({
    request: async <T>(): Promise<T> => {
      calls += 1
      if (calls === 1) await gate
      return { token: `token-${calls}`, expires_at: '2030-01-01T00:00:00Z' } as T
    },
    endpoint: () => null,
    note: () => {},
  })
  const pending = transport.token('respub', false)
  while (calls === 0) await new Promise(resolve => setTimeout(resolve, 1))
  transport.reset?.()
  release?.()
  assert.equal((await pending).token, 'token-1')
  // 在途结果属于上一个身份：不进缓存，下一次重新签发
  assert.equal((await transport.token('respub', false)).token, 'token-2')
  assert.equal(calls, 2)
})

test('token 流程有诊断日志，且不含 token 本身', async () => {
  const lines: string[] = []
  let calls = 0
  const transport = createDesignTransport({
    request: async <T>(): Promise<T> => {
      calls += 1
      return { token: `secret-token-${calls}`, expires_at: '2030-01-01T00:00:00Z' } as T
    },
    endpoint: () => null,
    // 开发模式也只记录状态变化，正常缓存命中保持静默。
    development: true,
    note: line => lines.push(line),
  })

  await transport.token('respub', false)
  await transport.token('respub', false)
  await transport.token('monkeyai-media', false)
  await transport.token('respub', true)

  const joined = lines.join('\n')
  assert.match(joined, /token respub request started \(cache miss\)/)
  assert.match(joined, /token respub issued in \d+ms, expires_at=2030-01-01T00:00:00Z/)
  assert.doesNotMatch(joined, /cache hit/)
  assert.match(joined, /token respub request started \(forced refresh\)/)
  assert.match(joined, /token monkeyai-media request started \(cache miss\)/)
  assert.doesNotMatch(joined, /secret-token/)
})
