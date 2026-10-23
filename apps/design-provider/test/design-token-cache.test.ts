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

test('token 流程有诊断日志，且不含 token 本身', async () => {
  const lines: string[] = []
  let calls = 0
  const transport = createDesignTransport({
    request: async <T>(): Promise<T> => {
      calls += 1
      return { token: `secret-token-${calls}`, expires_at: '2030-01-01T00:00:00Z' } as T
    },
    endpoint: () => null,
    // development 构建才输出缓存命中这类逐请求日志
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
  assert.match(joined, /token respub cache hit, expires in \d+s/)
  assert.match(joined, /token respub request started \(forced refresh\)/)
  assert.match(joined, /token monkeyai-media request started \(cache miss\)/)
  assert.doesNotMatch(joined, /secret-token/)
})
