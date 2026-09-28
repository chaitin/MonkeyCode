import { localMcpFile, localRulesFile } from './resource-paths.ts'
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, rmSync, readFileSync, existsSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { changeResourcePreferences, LocalConfig } from './local-config.ts'

test('legacy infrastructure filters are cleaned on read while new attempts are rejected', t => {
  const root = mkdtempSync(join(tmpdir(), 'monkeyai-infrastructure-filter-'))
  t.after(() => rmSync(root, { recursive: true, force: true }))
  const local = new LocalConfig(root, Buffer.alloc(32))
  const connector = '00000000-0000-4000-8000-000000000001', credential = '00000000-0000-4000-8000-000000000002'
  const infrastructure = ['CapabilitySearch', 'ToolSearch', 'ToolLoad', 'SkillSearch', 'SkillLoad', 'Skill', 'Workflow', 'StructuredOutput']
  local.patchPreferences({ resources: { enabled: { review: false }, tool_states: { docs: { write: false } }, connector_bindings: { [connector]: credential }, builtin_tools: { whitelist: ['Read', ...infrastructure], blacklist: ['Write', ...infrastructure] } } })
  const preferences = new LocalConfig(root, Buffer.alloc(32)).resourcePreferences()
  assert.deepEqual(preferences.builtin_tools, { whitelist: ['Read'], blacklist: ['Write'] })
  assert.deepEqual(preferences.enabled, { review: false })
  assert.deepEqual(preferences.tool_states, { docs: { write: false } })
  assert.deepEqual(preferences.connector_bindings, { [connector]: credential })
  for (const name of infrastructure) {
    assert.throws(() => changeResourcePreferences(preferences, { kind: 'builtin_tool', name, enabled: false }), /Invalid builtin tool name/)
    assert.throws(() => local.setResourcePreferences({ ...preferences, builtin_tools: { whitelist: [name] } }), /Invalid builtin tool name/)
  }
  local.setResourcePreferences(changeResourcePreferences(preferences, { kind: 'builtin_tool', name: 'Grep', enabled: true }))
  assert.deepEqual(local.resourcePreferences().builtin_tools.whitelist, ['Grep', 'Read'])
  local.patchPreferences({ resources: { ...preferences, builtin_tools: { whitelist: ['ToolSearch'] } } })
  const restricted = local.resourcePreferences()
  assert.deepEqual(restricted.builtin_tools.whitelist, ['ToolSearch'], 'a restricted whitelist must not become unrestricted')
  local.setResourcePreferences(changeResourcePreferences(restricted, { kind: 'builtin_tool', name: 'Read', enabled: true }))
  assert.deepEqual(local.resourcePreferences().builtin_tools.whitelist, ['Read'])
})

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

test('the config view masks MCP header and env values and saving merges blanks with stored secrets', (t) => {
  const root = mkdtempSync(join(tmpdir(), 'monkeyai-local-mcp-mask-'))
  t.after(() => rmSync(root, { recursive: true, force: true }))
  const local = new LocalConfig(root, Buffer.alloc(32, 3))
  local.setMcp([
    { name: 'http', transport: 'streamable-http', url: 'https://mcp.example', headers: { Authorization: 'Bearer secret', Accept: '' } },
    { name: 'cli', transport: 'stdio', command: 'tool', env: { TOKEN: 'top-secret', DEBUG: '1' } },
  ])
  // 视图：值全为空串，maskedKeys 只列磁盘上有值的键
  const view = local.mcpView()
  assert.deepEqual(view[0].headers, { Authorization: '', Accept: '' })
  assert.deepEqual(view[0].maskedKeys, { headers: ['Authorization'], env: [] })
  assert.deepEqual(view[1].env, { TOKEN: '', DEBUG: '' })
  assert.deepEqual(view[1].maskedKeys, { headers: [], env: ['TOKEN', 'DEBUG'] })
  assert.equal(JSON.stringify(view).includes('secret'), false)
  // 按视图的形状写回：空串保留旧值，非空覆盖，缺失即删除
  local.setMcp([
    { name: 'http', transport: 'streamable-http', url: 'https://mcp.example', headers: { Authorization: '', 'X-Extra': 'new' } },
    { name: 'cli', transport: 'stdio', command: 'tool', env: { TOKEN: 'rotated' } },
  ])
  const saved = local.listMcp()
  assert.deepEqual(saved[0].headers, { Authorization: 'Bearer secret', 'X-Extra': 'new' })
  assert.deepEqual(saved[1].env, { TOKEN: 'rotated' })
  // 改名后的服务器不继承旧值；本来就没有旧值的空串照写
  local.setMcp([{ name: 'renamed', transport: 'streamable-http', url: 'https://mcp.example', headers: { Authorization: '' } }])
  assert.deepEqual(local.listMcp()[0].headers, { Authorization: '' })
  assert.deepEqual(local.mcpView()[0].maskedKeys, { headers: [], env: [] })
})

test('an ephemeral data key refuses to persist local MCP configuration with a clear message', (t) => {
  const root = mkdtempSync(join(tmpdir(), 'monkeyai-local-mcp-ephemeral-'))
  t.after(() => rmSync(root, { recursive: true, force: true }))
  const local = new LocalConfig(root, Buffer.alloc(32, 4), { ephemeralKey: true })
  assert.throws(() => local.setMcp([{ name: 'cli', transport: 'stdio', command: 'tool', env: { TOKEN: 'x' } }]), /MONKEYAI_DATA_KEY is required/)
  assert.equal(existsSync(localMcpFile(root)), false)
  assert.deepEqual(local.mcpView(), [])
})

test('drafts survive a restart, stay per profile, and disappear with their session', (t) => {
  const root = mkdtempSync(join(tmpdir(), 'monkeyai-drafts-'))
  t.after(() => rmSync(root, { recursive: true, force: true }))
  const key = Buffer.alloc(32, 5)
  const a = new LocalConfig(join(root, 'a'), key)
  const b = new LocalConfig(join(root, 'b'), key)
  a.setDraft({ sessionId: 's1' }, { text: 'half written', files: [{ name: 'a.md', uri: 'file:///a.md', size: 2 }] })
  a.setDraft({ newSession: 'general' }, { text: 'typed on the home page', files: [] })
  b.setDraft({ sessionId: 's1' }, { text: 'another account', files: [] })

  const reopened = new LocalConfig(join(root, 'a'), key).drafts()
  assert.equal(reopened.sessions.s1.text, 'half written')
  assert.deepEqual(reopened.sessions.s1.files, [{ name: 'a.md', uri: 'file:///a.md', size: 2 }])
  assert.equal(reopened.newSessions.general.text, 'typed on the home page')
  assert.equal(new LocalConfig(join(root, 'b'), key).drafts().sessions.s1.text, 'another account', 'profiles do not share drafts')

  // 发出去或删光了就不留空壳；最后一条没了连文件一起删掉
  a.setDraft({ sessionId: 's1' }, { text: '', files: [] })
  assert.equal('s1' in a.drafts().sessions, false)
  a.forgetSessionDraft('missing')
  a.setDraft({ newSession: 'general' }, null)
  assert.deepEqual(a.drafts(), { sessions: {}, newSessions: {} })
  assert.equal(existsSync(join(root, 'a', 'drafts.json')), false)

  a.setDraft({ sessionId: 's2' }, { text: 'goes away with the session', files: [] })
  a.forgetSessionDraft('s2')
  assert.deepEqual(a.drafts().sessions, {})
})

test('a corrupt draft entry is skipped instead of losing the whole file, and absurd input is rejected', (t) => {
  const root = mkdtempSync(join(tmpdir(), 'monkeyai-drafts-bad-'))
  t.after(() => rmSync(root, { recursive: true, force: true }))
  const local = new LocalConfig(root, Buffer.alloc(32, 7))
  writeFileSync(join(root, 'drafts.json'), JSON.stringify({
    sessions: { good: { text: 'kept', files: [] }, broken: { text: 5 }, alsoBroken: { text: 'x', files: [{ name: 'a' }] } },
    newSessions: 'not an object',
  }))
  assert.deepEqual(local.drafts(), { sessions: { good: { text: 'kept', files: [] } }, newSessions: {} })
  assert.throws(() => local.setDraft({ sessionId: 's1' }, { text: 'x'.repeat(200_001), files: [] }), /Draft too large/)
  assert.throws(() => local.setDraft({ sessionId: 's1' }, { text: 'x', files: Array.from({ length: 101 }, () => ({ name: 'a', uri: 'file:///a' })) }), /Too many draft files/)
  assert.equal('s1' in local.drafts().sessions, false)
})

test('resolveMcp fills blank header and env values from the saved server without writing anything', (t) => {
  const root = mkdtempSync(join(tmpdir(), 'monkeyai-resolve-mcp-'))
  t.after(() => rmSync(root, { recursive: true, force: true }))
  const local = new LocalConfig(root, Buffer.alloc(32, 5))
  local.setMcp([{ name: 'remote', transport: 'streamable-http', url: 'https://mcp.invalid', headers: { Authorization: 'Bearer saved' } }, { name: 'tool', transport: 'stdio', command: 'npx', env: { TOKEN: 'saved-token' } }])
  const before = readFileSync(localMcpFile(root))
  // 空串取磁盘上的值，非空覆盖，新键照写；名字两边的空白去掉；视图字段不带进去
  const remote = local.resolveMcp({ name: ' remote ', transport: 'streamable-http', url: 'https://mcp.invalid/v2', headers: { Authorization: '', 'X-New': 'fresh' }, maskedKeys: { headers: ['Authorization'], env: [] } } as Parameters<typeof local.resolveMcp>[0])
  assert.deepEqual(remote, { name: 'remote', transport: 'streamable-http', url: 'https://mcp.invalid/v2', headers: { Authorization: 'Bearer saved', 'X-New': 'fresh' } })
  const tool = local.resolveMcp({ name: 'tool', transport: 'stdio', command: 'npx', env: { TOKEN: 'typed' } })
  assert.deepEqual(tool.env, { TOKEN: 'typed' })
  // 改了名字就不继承旧值：与保存时的规则一致
  assert.deepEqual(local.resolveMcp({ name: 'renamed', transport: 'stdio', command: 'npx', env: { TOKEN: '' } }).env, { TOKEN: '' })
  assert.deepEqual(before, readFileSync(localMcpFile(root)), 'testing must not touch the encrypted file')
  assert.deepEqual(local.listMcp().map((s) => s.name), ['remote', 'tool'])
  assert.throws(() => local.resolveMcp({ name: 'bad name', transport: 'stdio', command: 'x' }), /MCP names/)
  assert.throws(() => local.resolveMcp({ name: 'monkeyai_browser', transport: 'stdio', command: 'x' }), /reserved/)
  assert.throws(() => local.resolveMcp({ name: 'x', transport: 'sse' as 'stdio', url: 'https://x' }), /Invalid MCP transport/)
})

test('resolveMcp refuses to test with blank secrets when the saved configuration is unreadable', (t) => {
  const root = mkdtempSync(join(tmpdir(), 'monkeyai-resolve-mcp-unreadable-'))
  t.after(() => rmSync(root, { recursive: true, force: true }))
  new LocalConfig(root, Buffer.alloc(32, 5)).setMcp([{ name: 'remote', transport: 'streamable-http', url: 'https://mcp.invalid', headers: { Authorization: 'Bearer saved' } }])
  const other = new LocalConfig(root, Buffer.alloc(32, 6))
  assert.throws(() => other.resolveMcp({ name: 'remote', transport: 'streamable-http', url: 'https://mcp.invalid', headers: { Authorization: '' } }), /无法读取/)
  // 值都填全了就不需要磁盘上的东西，照样能测
  assert.deepEqual(other.resolveMcp({ name: 'remote', transport: 'streamable-http', url: 'https://mcp.invalid', headers: { Authorization: 'Bearer typed' } }).headers, { Authorization: 'Bearer typed' })
})
