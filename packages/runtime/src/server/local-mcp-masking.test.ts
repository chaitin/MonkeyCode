import { test } from 'node:test'
import assert from 'node:assert/strict'
import { EventEmitter } from 'node:events'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import * as acp from '@agentclientprotocol/sdk'
import type { LocalMcpServer } from '@monkeyai/protocol'
import { Runtime } from '../runtime.ts'
import type { Engine } from '../engines/types.ts'
import { LocalConfig } from '../store/local-config.ts'

// 不变量 5：本机 MCP 的 headers/env 是凭据，配置视图只给键名；编辑器留空表示保留旧值。

test('the config view never carries local MCP secrets and blank values keep the stored ones on save', async (t) => {
  const profile = mkdtempSync(join(tmpdir(), 'monkeyai-mcp-masking-'))
  t.after(() => rmSync(profile, { recursive: true, force: true }))
  const local = new LocalConfig(profile, Buffer.alloc(32, 5))
  local.setMcp([
    { name: 'remote', transport: 'streamable-http', url: 'https://mcp.example', headers: { Authorization: 'Bearer header-secret' } },
    { name: 'cli', transport: 'stdio', command: 'tool', env: { TOKEN: 'env-secret', LEVEL: 'debug' } },
  ])
  const engine = Object.assign(new EventEmitter(), {
    info: null,
    start: async () => {
      throw new Error('engine must not start in this test')
    },
    stop: async () => {},
  }) as unknown as Engine
  const runtime = new Runtime({ engine, profileDir: profile, local })
  const connection = acp.client({ name: 'test-ui' }).connect(runtime.app)
  t.after(async () => {
    connection.close()
    await runtime.shutdown()
  })
  await connection.agent.request(acp.methods.agent.initialize, { protocolVersion: acp.PROTOCOL_VERSION, clientCapabilities: {} })

  const view = await connection.agent.request<{ mcp: LocalMcpServer[] }>('_monkeyai/config/get', {})
  const text = JSON.stringify(view)
  assert.equal(text.includes('header-secret'), false)
  assert.equal(text.includes('env-secret'), false)
  const remote = view.mcp.find((s) => s.name === 'remote')!
  const cli = view.mcp.find((s) => s.name === 'cli')!
  assert.deepEqual(remote.headers, { Authorization: '' })
  assert.deepEqual(remote.maskedKeys, { headers: ['Authorization'], env: [] })
  assert.deepEqual(cli.env, { TOKEN: '', LEVEL: '' })
  assert.deepEqual(cli.maskedKeys, { headers: [], env: ['TOKEN', 'LEVEL'] })

  // 编辑器原样送回遮蔽后的视图，只改了一个非密字段：保存后凭据完好，空串没有覆盖它们
  const saved = await connection.agent.request<{ mcp: LocalMcpServer[] }>('_monkeyai/config/mcp/set', {
    servers: view.mcp.map((s) => (s.name === 'cli' ? { ...s, command: 'tool-v2' } : s)),
  })
  assert.equal(JSON.stringify(saved).includes('secret'), false)
  const stored = local.listMcp()
  assert.deepEqual(stored.find((s) => s.name === 'remote')!.headers, { Authorization: 'Bearer header-secret' })
  assert.deepEqual(stored.find((s) => s.name === 'cli')!.env, { TOKEN: 'env-secret', LEVEL: 'debug' })
  assert.equal(stored.find((s) => s.name === 'cli')!.command, 'tool-v2')
  assert.equal('maskedKeys' in stored[0], false, 'view-only fields are not persisted')

  // 运行时状态与资源目录也不带凭据
  const status = await connection.agent.request('_monkeyai/runtime/status', {})
  assert.equal(JSON.stringify(status).includes('secret'), false)
})
