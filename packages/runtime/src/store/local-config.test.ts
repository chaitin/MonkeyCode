import { localMcpFile, localRulesFile } from './resource-paths.ts'
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, rmSync, readFileSync, existsSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { LocalConfig } from './local-config.ts'

test('profile preferences are isolated and MCP secrets survive restart without plaintext files', (t) => {
  const root = mkdtempSync(join(tmpdir(), 'monkeyai-local-test-'))
  t.after(() => rmSync(root, { recursive: true, force: true }))
  const key = Buffer.alloc(32, 3)
  const a = new LocalConfig(join(root, 'a'), key)
  const b = new LocalConfig(join(root, 'b'), key)
  a.setDefaultModel('server-model-id')
  a.setLastWorkspace('/example/workspace')
  a.setAdditionalDirectories(['/example/extra', '/example/extra'])
  a.setMyRules('user instructions')
  a.setMcp([{ name: 'local', transport: 'stdio', command: 'test-command', env: { TOKEN: 'secret-env' } }])
  assert.equal(readFileSync(localMcpFile(join(root, 'a')), 'utf8').includes('secret-env'), false)
  const restarted = new LocalConfig(join(root, 'a'), key)
  assert.equal(restarted.defaultModel(), 'server-model-id')
  assert.equal(restarted.myRules(), 'user instructions')
  assert.equal(readFileSync(localRulesFile(join(root, 'a')), 'utf8'), 'user instructions')
  assert.equal(readFileSync(join(root, 'a', 'prefs.json'), 'utf8').includes('user instructions'), false)
  assert.equal(b.myRules(), '')
  assert.equal(restarted.listMcp()[0].env?.TOKEN, 'secret-env')
  assert.deepEqual(restarted.additionalDirectories(), ['/example/extra'])
  assert.equal(b.defaultModel(), null)
  restarted.setMcp([])
  restarted.setMcp([{ name: 'local', transport: 'stdio', command: 'recreated' }])
  assert.equal(restarted.listMcp()[0].command, 'recreated')
  assert.equal(existsSync(join(root, 'a', 'monkeyai.db')), false)
})

test('corrupt preference and MCP credentials are reported, not overwritten with empty defaults', (t) => {
  const root = mkdtempSync(join(tmpdir(), 'monkeyai-corrupt-test-'))
  t.after(() => rmSync(root, { recursive: true, force: true }))
  const file = join(root, 'prefs.json')
  writeFileSync(file, '{corrupt')
  const local = new LocalConfig(root, Buffer.alloc(32, 2))
  assert.throws(() => local.setDefaultModel('replacement'))
  assert.equal(readFileSync(file, 'utf8'), '{corrupt')
  local.setMcp([{ name: 'mcp', transport: 'stdio', command: 'test' }])
  assert.throws(() => new LocalConfig(root, Buffer.alloc(32, 3)).listMcp())
})

test('an unreadable MCP file is reported for runtime use without being replaced by later saves', (t) => {
  const root = mkdtempSync(join(tmpdir(), 'monkeyai-mcp-unreadable-'))
  t.after(() => rmSync(root, { recursive: true, force: true }))
  new LocalConfig(root, Buffer.alloc(32, 5)).setMcp([{ name: 'local', transport: 'stdio', command: 'test', env: { TOKEN: 'secret' } }])
  const original = readFileSync(localMcpFile(root), 'utf8')
  const other = new LocalConfig(root, Buffer.alloc(32, 6))
  assert.deepEqual(other.mcpConfig(), [])
  assert.match(other.mcpError() ?? '', /无法读取/)
  assert.throws(() => other.listMcp())
  assert.throws(() => other.setMcp([{ name: 'replacement', transport: 'stdio', command: 'x' }]), /拒绝覆盖/)
  assert.equal(readFileSync(localMcpFile(root), 'utf8'), original)
  const owner = new LocalConfig(root, Buffer.alloc(32, 5))
  assert.equal(owner.mcpError(), null)
  assert.equal(owner.mcpConfig()[0].env?.TOKEN, 'secret')
})
