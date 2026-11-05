/**
 * [INPUT]: 依赖设计能力黑盒夹具与真实 runtime 的凭据交接入口。
 * [OUTPUT]: 验证目录重复读取复用结果，账号切换后经 runtime 通知清空资源身份与完整目录缓存。
 * [POS]: 身份变化与设计资源来源之间的跨进程契约回归。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
import assert from 'node:assert/strict'
import test from 'node:test'
import { MONKEYAI_METHODS as M } from '@monkeyai/protocol/methods'
import type { DesignCatalog } from '@monkeyai/protocol'
import type { DesignResourceClient } from '../src/catalog/resource-client.ts'
import { createFixtureResources } from './resource-fixtures.ts'
import { eventually, startDesign } from './harness.ts'

test('runtime 广播账号切换后，设计能力丢弃按旧身份拿到的资源缓存', { timeout: 60_000 }, async t => {
  const resets: string[] = []
  const fixture = createFixtureResources()
  let reads = 0
  const resources: DesignResourceClient = {
    ...fixture,
    async list(source, kind, params) { reads++; return fixture.list(source, kind, params) },
    reset: () => { resets.push('reset') },
  }
  const app = await startDesign(t, { resources })
  const first = await app.ui<DesignCatalog>('design_catalog', { resource: 'design-system' })
  assert.ok(first.designSystems.length > 0)
  const loaded = reads
  assert.ok(loaded > 0)
  await app.ui('design_catalog', { resource: 'design-system' })
  assert.equal(reads, loaded)

  // 像宿主重新登录那样，把新账号的凭据交给正在运行的 runtime
  const host = await app.capability({ schema_version: 1, kind: 'capability', id: 'credentials-test', version: '1', provides: { mcp: [] } })
  await host.request(M.authCredentials.name, {
    server: app.serverUrl,
    tokens: { accessToken: 'switched-access', refreshToken: 'switched-refresh', expiresAt: new Date(Date.now() + 3600_000).toISOString() },
  })

  await eventually(() => resets.length === 1, 'design resource cache reset after credentials change')
  const next = await app.ui<DesignCatalog>('design_catalog', { resource: 'design-system' })
  assert.deepEqual(next.designSystems, first.designSystems)
  assert.equal(reads, loaded * 2)
  assert.ok(app.logs.some(line => line.includes('credentials changed, cached identity dropped')), app.logs.join('\n'))
})
