import { test } from 'node:test'
import assert from 'node:assert/strict'
import { EventEmitter } from 'node:events'
import { mkdtempSync, readdirSync, readFileSync, rmSync, statSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, dirname } from 'node:path'
import { fileURLToPath } from 'node:url'
import * as acp from '@agentclientprotocol/sdk'
import { MONKEYAI_METHODS, monkeyaiMethodNames } from '@monkeyai/protocol/methods'
import { Runtime } from '../runtime.ts'
import type { Engine } from '../engines/types.ts'
import { LocalConfig } from '../store/local-config.ts'

// 方法表是 `_monkeyai/*` 扩展方法的唯一定义：运行时注册的方法必须与表完全一致。

const INVALID_PARAMS = -32602
const METHOD_NOT_FOUND = -32601

function sources(dir: string): string[] {
  return readdirSync(dir).flatMap((name) => {
    const path = join(dir, name)
    if (statSync(path).isDirectory()) return sources(path)
    return name.endsWith('.ts') && !name.endsWith('.test.ts') ? [path] : []
  })
}

test('runtime source never spells a _monkeyai method name outside the method table', () => {
  const root = join(dirname(fileURLToPath(import.meta.url)), '..')
  // 只认完整方法名；`method.startsWith('_monkeyai/')` 这类前缀判断不算
  const offenders = sources(root).filter((file) => /['"`]_monkeyai\/[a-z]/.test(readFileSync(file, 'utf8')))
  assert.deepEqual(offenders, [], 'register and send extension methods through MONKEYAI_METHODS')
})

test('every client→runtime method in the table is registered and validates its parameters', async (t) => {
  const profile = mkdtempSync(join(tmpdir(), 'monkeyai-methods-'))
  const engine = Object.assign(new EventEmitter(), {
    info: { name: 'test', version: '1', protocolVersion: '1', capabilities: [] },
    start: async () => ({ name: 'test', version: '1', protocolVersion: '1', capabilities: [] }),
    stop: async () => {},
    listExperts: async () => [],
  }) as unknown as Engine
  const runtime = new Runtime({ engine, profileDir: profile, local: new LocalConfig(profile, Buffer.alloc(32, 1)) })
  const connection = acp.client({ name: 'test-ui' }).connect(runtime.app)
  t.after(async () => {
    connection.close()
    await runtime.shutdown()
    rmSync(profile, { recursive: true, force: true })
  })
  await connection.agent.request(acp.methods.agent.initialize, { protocolVersion: acp.PROTOCOL_VERSION, clientCapabilities: {} })
  const code = async (method: string, params: unknown): Promise<number | undefined> => {
    try {
      await connection.agent.request(method, params)
      return undefined
    } catch (error) {
      return (error as { code?: number }).code
    }
  }
  // 非对象参数对表里的每个方法都应被参数校验拒绝，而不是"方法不存在"
  for (const name of monkeyaiMethodNames('client→runtime')) assert.equal(await code(name, 12345), INVALID_PARAMS, name)
  assert.equal(await code('_monkeyai/not/registered', {}), METHOD_NOT_FOUND)
  // 必填字段缺失同样以 invalidParams 返回，带上原因
  await assert.rejects(connection.agent.request(MONKEYAI_METHODS.sessionMessages.name, {}), (error: { code?: number; data?: { reason?: string } }) => error.code === INVALID_PARAMS && error.data?.reason === 'missing_sessionId')
  await assert.rejects(connection.agent.request(MONKEYAI_METHODS.resourcesGet.name, { kind: 'model', id: 'x' }), (error: { data?: { reason?: string } }) => error.data?.reason === 'invalid_kind')
  // 没有必填字段的方法允许省略参数
  assert.equal(await code(MONKEYAI_METHODS.runtimeStatus.name, undefined), undefined)
})

test('the table carries a direction and summary for every method and names are unique', () => {
  const names = monkeyaiMethodNames()
  assert.equal(new Set(names).size, names.length)
  for (const spec of Object.values(MONKEYAI_METHODS)) {
    assert.match(spec.name, /^_monkeyai\//)
    assert.ok(spec.summary.length > 0, spec.name)
    assert.ok(['client→runtime', 'runtime→client'].includes(spec.direction))
  }
})
