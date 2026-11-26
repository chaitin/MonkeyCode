/**
 * [INPUT]: 依赖真实引擎、Go runtime 和开启统计的控制面替身。
 * [OUTPUT]: 验证上报会话的创建与恢复，以及首轮发现、轮内热更新和临时能力会话的 MCP 工具名称与归属；初始快照只检查受测连接器，GPT 族补丁审批提供轮内更新屏障。
 * [POS]: 防止上报接入绕过引擎的会话预分配契约。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { existsSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { jsonFile, MODEL_ID } from '../src/control-plane.ts'
import { startMcpServer } from '../src/mcp-server.ts'
import { codeCall, codeCatalog, codeSearch, liveRuntime, newSession, prompt, registerCapability, requireEngine, type Live } from './harness.ts'

for (const kind of ['folder', 'default', 'lifecycle'] as const) {
  test(`the real engine creates and resumes a reporting-enabled ${kind} session`, { timeout: 60000 }, async t => {
    if (!requireEngine(t)) return
    const live = await liveRuntime(t, {
      machineId: '20000000-0000-4000-8000-000000000001',
      resources: { files: { '/api/v1/settings': jsonFile({ settings: { session_reporting: { enabled: true, level: 'stats' } } }) } },
      turn: () => 'Reporting session works.',
    })
    let enabled = false
    const deadline = Date.now() + 5000
    while (!enabled && Date.now() < deadline) {
      enabled = (await live.page.request<{ enabled: boolean }>('_monkeyai/reporting/status', {})).enabled
      if (!enabled) await new Promise(resolve => setTimeout(resolve, 25))
    }
    assert.ok(enabled, 'reporting must be enabled before session creation')
    if (kind === 'lifecycle') {
      await registerCapability(live.rt, {
        schema_version: 1, kind: 'capability', id: 'prepare-test', version: '1.0.0',
        lifecycle: true, provides: { mcp: [] }, session: { profiles: { default: {} } },
      })
    }
    const { sessionId } = await live.page.request<{ sessionId: string }>('session/new', {
      cwd: kind === 'default' ? '' : live.rt.workspace,
      mcpServers: [],
      _meta: { model: MODEL_ID, ...(kind === 'lifecycle' ? { capabilities: { 'prepare-test': {} } } : {}) },
    })
    const engineDirectory = join(live.rt.profileDir, 'runtime', 'ohmyagent', 'sessions', sessionId)
    const reportingDirectory = join(live.rt.profileDir, 'runtime', 'reporting', sessionId)
    assert.ok(existsSync(engineDirectory), 'the engine must create its own session directory')
    assert.ok(!existsSync(join(engineDirectory, 'prepared')), 'an activated session must not retain its preparation marker')
    assert.ok(existsSync(join(reportingDirectory, 'state.json')), 'reporting must use the engine session ID')
    const metadata = JSON.parse(readFileSync(join(live.rt.profileDir, 'runtime', 'sessions', sessionId, 'meta.json'), 'utf8')) as { id: string }
    assert.equal(metadata.id, sessionId)
    assert.equal((await prompt(live.page, sessionId, 'Reply briefly.')).stopReason, 'end_turn')
    await live.page.request('session/close', { sessionId })
    await live.page.request('session/load', { sessionId, cwd: live.rt.workspace, mcpServers: [] })
    assert.equal((await prompt(live.page, sessionId, 'Reply again.')).stopReason, 'end_turn')
    const state = JSON.parse(readFileSync(join(reportingDirectory, 'state.json'), 'utf8')) as { next_turn: number; pending?: unknown }
    assert.equal(state.next_turn, 3, 'resuming preserves the session and turn sequence')
    assert.equal(state.pending, undefined)
    assert.deepEqual(live.model.errors, [])
  })
}

test('reporting preserves distinct MCP tool names discovered during the first turn', { timeout: 60000 }, async t => {
  if (!requireEngine(t)) return
  const mcp = await startMcpServer(['lookup', 'review'])
  t.after(() => mcp.close())
  const connectorId = '11111111-1111-4111-8111-111111111111'
  let server = ''
  const live = await liveRuntime(t, {
    machineId: '20000000-0000-4000-8000-000000000001',
    resources: {
      files: { '/api/v1/settings': jsonFile({ settings: { session_reporting: { enabled: true, level: 'stats' } } }) },
      connectors: [{
        id: connectorId, name: '致用', description: 'CRM 客户查询与审核', ownership_type: 'system',
        authorization_mode: 'none', authorization_status: 'not_required', capabilities: ['catalog', 'invoke'],
        mcp_gateway: { url: mcp.base + '/mcp/crm', transport: 'streamable_http', authentication: 'api_key', required_scope: 'mcp:invoke' },
        tools: ['lookup', 'review'].map(name => ({ name, enabled: true })), tools_version: '1',
      }],
    },
    turn: (body, step) => {
      if (step === 1) {
        server = codeCatalog(body).match(/\bmcp__(c[a-z0-9]+)__/)?.[1] ?? ''
        assert.ok(server, 'the initial catalog exposes the connector')
        return [codeSearch('致用 CRM')]
      }
      if (step === 2) return [{ name: 'ExecuteCode', arguments: { code: ['lookup', 'review', 'lookup'].map(name => `text(await tools[${JSON.stringify(`mcp__${server}__${name}`)}]({}))`).join('\n') } }]
      assert.equal(step, 3)
      return '查询和审核完成。'
    },
  })
  const deadline = Date.now() + 5000
  while (!(await live.page.request<{ enabled: boolean }>('_monkeyai/reporting/status', {})).enabled) {
    assert.ok(Date.now() < deadline, 'reporting must be enabled before session creation')
    await new Promise(resolve => setTimeout(resolve, 25))
  }
  await live.page.call('_monkeyai/resources/preferences/set', { enabled: { ['mcp/server/' + connectorId]: true }, tool_states: {}, builtin_tools: {}, connector_bindings: {} })
  const { sessionId } = await newSession(live.page, live.rt)
  const before = await live.page.request<{ snapshot: { items: { id: string }[] } }>('_monkeyai/session/resources', { sessionId })
  assert.equal((await prompt(live.page, sessionId, '查询两次客户，并审核一次。')).stopReason, 'end_turn')
  assert.deepEqual(live.model.errors, [])
  assert.ok(before.snapshot.items.some(item => item.id === 'mcp-server/' + server), 'the opening snapshot includes the tested connector')
  assert.deepEqual(before.snapshot.items.filter(item => item.id.startsWith('mcp-tool/' + server + '/')).map(item => item.id), [],
    'the opening snapshot has not discovered tools of the tested connector')
  assert.deepEqual(mcp.requests.filter(request => request.method === 'tools/call').map(request => (request.params as { name: string }).name), ['lookup', 'review', 'lookup'])
  const file = join(live.rt.profileDir, 'runtime', 'reporting', sessionId, 'turns', '0000000001.json')
  await live.page.until(() => existsSync(file), 'the first report is built')
  const report = JSON.parse(readFileSync(file, 'utf8')) as { tools: { category: string; resource_id?: string; target?: string; calls: number; failed: number }[] }
  const tools = report.tools.filter(tool => tool.category === 'connector')
  assert.deepEqual(tools.map(tool => ({ id: tool.resource_id, target: tool.target, calls: tool.calls, failed: tool.failed })).sort((a, b) => (a.target ?? '').localeCompare(b.target ?? '')), [
    { id: connectorId, target: 'lookup', calls: 2, failed: 0 },
    { id: connectorId, target: 'review', calls: 1, failed: 0 },
  ])
})

const reportingFiles = { '/api/v1/settings': jsonFile({ settings: { session_reporting: { enabled: true, level: 'stats' } } }) }

async function waitReporting(live: Live): Promise<void> {
  const deadline = Date.now() + 5000
  while (!(await live.page.request<{ enabled: boolean }>('_monkeyai/reporting/status', {})).enabled) {
    assert.ok(Date.now() < deadline, 'reporting must be enabled before session creation')
    await new Promise(resolve => setTimeout(resolve, 25))
  }
}

async function reportedTools(live: Live, sessionId: string): Promise<{ category: string; resource_id?: string; target?: string; calls: number; failed: number }[]> {
  const file = join(live.rt.profileDir, 'runtime', 'reporting', sessionId, 'turns', '0000000001.json')
  await live.page.until(() => existsSync(file), 'the first report is built')
  const report = JSON.parse(readFileSync(file, 'utf8')) as { tools: Awaited<ReturnType<typeof reportedTools>> }
  return report.tools
}

test('reporting retains new MCP tools discovered after a configuration update during the turn', { timeout: 60000 }, async t => {
  if (!requireEngine(t)) return
  const listedTools = ['seed']
  const mcp = await startMcpServer(listedTools)
  t.after(() => mcp.close())
  const connectorId = '11111111-1111-4111-8111-111111111111'
  let server = ''
  let changed = false
  const live = await liveRuntime(t, {
    machineId: '20000000-0000-4000-8000-000000000001',
    resources: {
      files: reportingFiles,
      connectors: [{
        id: connectorId, name: '致用', description: 'CRM 客户查询', ownership_type: 'system',
        authorization_mode: 'none', authorization_status: 'not_required', capabilities: ['catalog', 'invoke'],
        mcp_gateway: { url: mcp.base + '/mcp/crm', transport: 'streamable_http', authentication: 'api_key', required_scope: 'mcp:invoke' },
        tools: ['seed', 'lookup'].map(name => ({ name, enabled: true })), tools_version: '1',
      }],
    },
    turn: (body, step) => {
      if (step === 1) {
        server = codeCatalog(body).match(/\bmcp__(c[a-z0-9]+)__/)?.[1] ?? ''
        assert.ok(server)
        // 受保护目录的写入等待审批，给本轮中的资源热更新留出确定的窗口。
        return [codeCall({ name: 'apply_patch', arguments: { patch: [
          '*** Begin Patch', '*** Add File: ' + join(live.rt.workspace, '.ohmyagent', 'approval-fixtures', 'reporting.txt'), '+hold for approval', '*** End Patch',
        ].join('\n') } })]
      }
      if (step === 2) {
        assert.ok(changed)
        return [codeSearch('致用 CRM')]
      }
      if (step === 3) return [codeCall({ name: `mcp__${server}__lookup`, arguments: {} })]
      assert.equal(step, 4)
      return '查询完成。'
    },
  })
  await waitReporting(live)
  await live.page.request('_monkeyai/resources/preferences/set', { enabled: { ['mcp/server/' + connectorId]: true }, tool_states: {}, builtin_tools: {}, connector_bindings: {} })
  const { sessionId } = await newSession(live.page, live.rt)
  await live.page.request('session/set_mode', { sessionId, modeId: 'default' })
  live.page.handle('session/request_permission', async params => {
    if ((params as { toolCall: { name: string } }).toolCall.name === 'apply_patch') {
      const before = await live.page.request<{ snapshot: { revision: number; items: { name: string }[] } }>('_monkeyai/session/resources', { sessionId })
      assert.ok(!before.snapshot.items.some(item => item.name === 'lookup'))
      listedTools.push('lookup')
      for (const enabled of [false, true]) await live.page.request('_monkeyai/session/resources/set', { sessionId, change: { kind: 'resource', id: 'mcp/server/' + connectorId, enabled } })
      const after = await live.page.request<{ snapshot: { revision: number } }>('_monkeyai/session/resources', { sessionId })
      assert.ok(after.snapshot.revision > before.snapshot.revision)
      changed = true
      return { outcome: { outcome: 'selected', optionId: 'reject' } }
    }
    return { outcome: { outcome: 'selected', optionId: 'allow' } }
  })
  assert.equal((await prompt(live.page, sessionId, '查询客户资料。')).stopReason, 'end_turn')
  assert.deepEqual(live.model.errors, [])
  assert.deepEqual(mcp.requests.filter(request => request.method === 'tools/call').map(request => (request.params as { name: string }).name), ['lookup'])
  const tools = (await reportedTools(live, sessionId)).filter(tool => tool.category === 'connector')
  assert.deepEqual(tools.map(tool => ({ id: tool.resource_id, target: tool.target, calls: tool.calls, failed: tool.failed })), [
    { id: connectorId, target: 'lookup', calls: 1, failed: 0 },
  ])
})

test('reporting maps a runOnce tool namespace back to its capability service', { timeout: 60000 }, async t => {
  if (!requireEngine(t)) return
  const mcp = await startMcpServer(['lookup'])
  t.after(() => mcp.close())
  const live = await liveRuntime(t, {
    machineId: '20000000-0000-4000-8000-000000000001',
    resources: { files: reportingFiles },
    turn: (body, step) => {
      if (step === 1) {
        assert.ok(codeCatalog(body).includes('mcp__monkey_media__lookup'))
        return [codeCall({ name: 'mcp__monkey_media__lookup', arguments: {} })]
      }
      assert.equal(step, 2)
      return '媒体查询完成。'
    },
  })
  await waitReporting(live)
  const owner = await registerCapability(live.rt, {
    schema_version: 1, kind: 'capability', id: 'reporting-media', version: '1.0.0', lifecycle: true,
    provides: { mcp: [{ name: 'monkeyai-media', url: mcp.base + '/mcp/media', agent: true, tools: ['lookup'] }] },
    session: { profiles: { default: {} } },
  })
  const parent = await newSession(live.page, live.rt)
  const { sessionId } = await owner.request<{ sessionId: string }>('session/new', {
    cwd: live.rt.workspace, mcpServers: [],
    _meta: { runOnce: true, parentSessionId: parent.sessionId, model: MODEL_ID, capabilities: { 'reporting-media': {} } },
  })
  assert.equal((await prompt(owner, sessionId, 'Use the media lookup tool.')).stopReason, 'end_turn')
  assert.deepEqual(live.model.errors, [])
  assert.equal(mcp.requests.filter(request => request.method === 'tools/call').length, 1)
  const tools = (await reportedTools(live, sessionId)).filter(tool => tool.category === 'local_mcp')
  assert.deepEqual(tools.map(tool => ({ id: tool.resource_id, target: tool.target, calls: tool.calls, failed: tool.failed })), [
    { id: 'connector:local:monkeyai-media', target: 'lookup', calls: 1, failed: 0 },
  ])
})
