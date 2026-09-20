import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { LocalConfig } from '../store/local-config.ts'
import { startRuntime } from '../test-helpers/runtime-harness.ts'

test('new and restored sessions preload only explicit MCP tool choices inside the session policy', async t => {
  const root = mkdtempSync(join(tmpdir(), 'monkeyai-preload-'))
  const local = new LocalConfig(root, Buffer.alloc(32, 1))
  local.setMcp([
    { name: 'docs', transport: 'stdio', command: 'fixture', tool_filter: { whitelist: ['read', 'write'], blacklist: ['write'] } },
    { name: 'disabled', transport: 'stdio', command: 'fixture' },
  ])
  local.setResourcePreferences({ enabled: { 'mcp/docs': true, 'mcp/disabled': false }, tool_states: {}, builtin_tools: {}, connector_bindings: {} })
  const f = await startRuntime(t, { root })
  t.after(async () => { await f.close(); rmSync(root, { recursive: true, force: true }) })
  const client = f.client('preload')
  await client.init()
  const creates = () => f.engineLog().filter(item => item.direction === 'in' && item.message.method === 'session/create')
  await client.newSession()
  assert.equal(creates().at(-1)!.message.params?.preload_tools, undefined, 'enabling a connector does not preload its whole catalog')
  const selected = await client.newSession({ resourceChanges: [
    { kind: 'mcp_tool', server: 'docs', name: 'read', enabled: true },
    { kind: 'mcp_tool', server: 'docs', name: 'write', enabled: true },
    { kind: 'mcp_tool', server: 'docs', name: 'delete', enabled: true },
    { kind: 'mcp_tool', server: 'disabled', name: 'read', enabled: true },
  ] })
  assert.deepEqual(creates().at(-1)!.message.params?.preload_tools, ['mcp__docs__read'])
  await f.runtime.restartEngine()
  await client.prompt(selected, 'hello')
  assert.deepEqual(creates().at(-1)!.message.params?.preload_tools, ['mcp__docs__read'], 'restoration uses the saved per-session selection')
})
