import { test } from 'node:test'
import assert from 'node:assert/strict'
import { EventEmitter } from 'node:events'
import { mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import * as acp from '@agentclientprotocol/sdk'
import { Runtime } from '../runtime.ts'
import type { Engine } from '../engines/types.ts'
import { LocalConfig } from '../store/local-config.ts'
import { localMcpFile } from '../store/resource-paths.ts'

// 数据密钥换了或文件坏了：运行时要能启动并说明原因，不能进入退出重启循环，也不能覆盖原文件。

test('an undecryptable local MCP file does not prevent the runtime from starting and is never overwritten', async (t) => {
  const profile = mkdtempSync(join(tmpdir(), 'monkeyai-mcp-recovery-'))
  t.after(() => rmSync(profile, { recursive: true, force: true }))
  new LocalConfig(profile, Buffer.alloc(32, 7)).setMcp([{ name: 'saved', transport: 'stdio', command: 'keep-me', env: { TOKEN: 'secret' } }])
  const file = localMcpFile(profile)
  const original = readFileSync(file, 'utf8')

  const engine = Object.assign(new EventEmitter(), {
    info: null,
    start: async () => {
      throw new Error('engine must not start in this test')
    },
    stop: async () => {},
  }) as unknown as Engine
  const runtime = new Runtime({ engine, profileDir: profile, local: new LocalConfig(profile, Buffer.alloc(32, 8)) })
  const connection = acp.client({ name: 'test-ui' }).connect(runtime.app)
  t.after(async () => {
    connection.close()
    await runtime.shutdown()
  })
  await connection.agent.request(acp.methods.agent.initialize, { protocolVersion: acp.PROTOCOL_VERSION, clientCapabilities: {} })
  const view = await connection.agent.request<{ mcp: unknown[]; mcpError: string | null }>('_monkeyai/config/get', {})
  assert.deepEqual(view.mcp, [])
  assert.match(view.mcpError ?? '', /本机 MCP 配置无法读取/)
  await assert.rejects(connection.agent.request('_monkeyai/config/mcp/set', { servers: [{ name: 'replacement', transport: 'stdio', command: 'x' }] }), /拒绝覆盖/)
  assert.equal(readFileSync(file, 'utf8'), original)
  assert.equal(original.includes('secret'), false)
})
