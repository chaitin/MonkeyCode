import { test } from 'node:test'
import assert from 'node:assert/strict'
import { createServer } from 'node:http'
import { existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import * as acp from '@agentclientprotocol/sdk'
import type { AgentConnector, AgentCredential, SessionResourceState } from '@monkeyai/protocol'
import { Runtime } from '../runtime.ts'
import { OhmyagentEngine } from '../engines/ohmyagent/engine.ts'
import { LocalConfig } from '../store/local-config.ts'
import { ConfigSync } from '../sync/config-sync.ts'
import { connectorName, ResourceSync } from '../sync/resources.ts'
import { AgentApi } from './api.ts'

const platform = ({ darwin: 'mac', win32: 'win', linux: 'linux' } as Record<string, string>)[process.platform]
const binary = fileURLToPath(new URL(`../../../../apps/desktop/resources/bin/${platform}-${process.arch}/ohmyagent${process.platform === 'win32' ? '.exe' : ''}`, import.meta.url))
const owner = '11111111-1111-4111-8111-111111111111', connectorId = '22222222-2222-4222-8222-222222222222'
const a = '33333333-3333-4333-8333-333333333333', b = '44444444-4444-4444-8444-444444444444', expertId = '55555555-5555-4555-8555-555555555555'
const tool = (name: string, description = name) => ({ name, description, input_schema: { type: 'object', properties: {} }, enabled: true })

test('credential selection reaches real MCP contexts, preserves expert scope, refreshes schemas and never falls back after revocation', { timeout: 45000 }, async t => {
  if (!existsSync(binary)) { t.skip('Bundled engine unavailable'); return }
  const profile = mkdtempSync(join(tmpdir(), 'monkeyai-credential-contexts-'))
  let url = '', revision = 1, count = 0, revokedA = false, bRevision = 1
  const gatewayPaths: string[] = [], modelRequests: any[] = [], resolutions: any[] = []
  const credential = (id: string): AgentCredential => ({ id, connector_id: connectorId, user: { id: owner, name: 'Owner' }, name: id === a ? 'Work' : 'Personal', revision: id === b ? bRevision : 1, config_revision: 1,
    authorization_status: 'authorized', connection_status: 'connected', tools: id === a ? [tool('read', 'Work data'), tool('write')] : [tool('read', bRevision === 1 ? 'Personal data' : 'Updated personal schema'), tool(bRevision === 1 ? 'delete' : 'fresh')],
    mcp_gateway: { url: `${url}/mcp/connectors/${connectorId}/credentials/${id}`, transport: 'streamable_http', authentication: 'api_key', required_scope: 'mcp:invoke' } })
  const connector = (): AgentConnector => ({ id: connectorId, name: 'Workspace', ownership_type: 'user', user: { id: owner, name: 'Owner' }, authorization_mode: 'independent', authorization_method: 'http_header', capabilities: ['catalog', 'invoke'], credentials: [a, b].slice(0, count).filter(id => id !== a || !revokedA).map(credential) })
  const manifest = () => ({ expert_id: expertId, name: 'Reader', prompt: 'Read only.', version: String(revision), available: count > 0, rules: [], skills: [], connectors: [{ ...connector(), required: true, tool_allowlist: ['read'], tool_denylist: [], credentials: connector().credentials!.map(c => ({ ...c, tools: c.tools.filter(t => t.name === 'read') })) }], issues: count ? [] : [{ connector_id: connectorId, code: 'authorization_required', blocking: true }] })
  const server = createServer(async (req, res) => {
    // 目录接口现在带分页参数（?page=1&page_size=100），按路径分发，查询串不参与匹配
    const path = new URL(req.url ?? '/', 'http://fixture').pathname
    let body = ''; for await (const chunk of req) body += chunk
    const input = body ? JSON.parse(body) : undefined
    res.setHeader('Content-Type', 'application/json')
    const json = (value: unknown) => res.end(JSON.stringify(value))
    if (path.startsWith('/mcp/')) {
      assert.equal(req.headers.authorization, 'Bearer invocation-key')
      assert.match(String(req.headers['x-monkeyai-resource-version']), /^[a-f0-9]{64}$/)
      gatewayPaths.push(path)
      const id = path.split('/').at(-1)!
      if (id === a && revokedA) return res.writeHead(403).end('{}')
      if (input?.method === 'initialize') return json({ jsonrpc: '2.0', id: input.id, result: { protocolVersion: '2025-03-26', capabilities: { tools: {} }, serverInfo: { name: 'credential-fixture', version: '1' } } })
      if (input?.method === 'tools/list') return json({ jsonrpc: '2.0', id: input.id, result: { tools: credential(id).tools.map(({ input_schema, ...value }) => ({ ...value, inputSchema: input_schema })) } })
      if (input?.id !== undefined) return json({ jsonrpc: '2.0', id: input.id, result: {} })
      return res.writeHead(202).end()
    }
    if (path === '/v1/chat/completions') {
      if (Array.isArray(input.tools)) modelRequests.push(input)
      if (!input.stream) return json({ choices: [{ message: { role: 'assistant', content: 'Context test' }, finish_reason: 'stop' }] })
      res.setHeader('Content-Type', 'text/event-stream')
      // ToolSearch 只返回清单（每行 “- 名字 (deferred, tool:mcp:server:name): 描述”），没有 schema；
      // 把这个连接器的能力 ID 交给 ToolLoad，下一次模型请求里才会出现工具 schema。ToolLoad 的结果是一句纯文本，不再触发调用。
      let invocation: { name: string; arguments: string } | undefined
      if (Array.isArray(input.tools)) {
        if (input.messages.at(-1).role === 'user') {
          invocation = { name: 'ToolSearch', arguments: JSON.stringify({ query: connectorName(connectorId), limit: 20 }) }
        } else {
          const last = String(input.messages.filter((message: any) => message.role === 'tool').at(-1)?.content ?? '')
          const ids = [...last.matchAll(/^- (mcp__\S+) \((?:deferred|already loaded), (tool:mcp:[^)]+)\): /gm)]
            .filter(([, name]) => name.startsWith('mcp__' + connectorName(connectorId) + '__')).map(([, , id]) => id)
          if (ids.length) invocation = { name: 'ToolLoad', arguments: JSON.stringify({ ids }) }
        }
      }
      if (invocation) {
        const call = { index: 0, id: 'fixture-' + invocation.name, type: 'function', function: invocation }
        return res.end('data: ' + JSON.stringify({ choices: [{ index: 0, delta: { role: 'assistant', tool_calls: [call] }, finish_reason: null }] }) + '\n\ndata: ' + JSON.stringify({ choices: [{ index: 0, delta: {}, finish_reason: 'tool_calls' }] }) + '\n\ndata: [DONE]\n\n')
      }
      return res.end('data: ' + JSON.stringify({ choices: [{ index: 0, delta: { role: 'assistant', content: 'done' }, finish_reason: null }] }) + '\n\ndata: ' + JSON.stringify({ choices: [{ index: 0, delta: {}, finish_reason: 'stop' }] }) + '\n\ndata: [DONE]\n\n')
    }
    assert.equal(req.headers.authorization, 'Bearer access-token')
    if (path === '/api/v1/models') return json({ version: '1', model_gateway: { base_url: url + '/v1', authentication: 'api_key' }, models: [{ id: 'model', model: 'model', display_name: 'Model', protocol: 'openai_chat_completions', ownership_type: 'system', user: { id: owner, name: 'Owner' }, context_window_tokens: 32000, max_output_tokens: 1000, supports_vision: false, credit_multiplier: 1 }] })
    if (path === '/api/v1/connectors') return json({ version: String(revision), connectors: [connector()] })
    // 规则和技能目录也是会话前置条件（没拉到规则 session/new 会被拒），这里给空目录
    if (path === '/api/v1/rules') return json({ version: String(revision), rules: [] })
    if (path === '/api/v1/skills') return json({ version: String(revision), skills: [] })
    if (path === '/api/v1/experts') return json({ version: String(revision), experts: [{ id: expertId, name: 'Reader', version: String(revision), manifest_path: '/api/v1/experts/' + expertId + '/manifest', available: count > 0, issues: manifest().issues }] })
    if (req.url?.endsWith('/manifest')) return json(manifest())
    if (path === '/api/v1/resources/resolve') {
      resolutions.push(input)
      const active = Boolean(input.expert_id || input.connector_ids?.includes(connectorId))
      const result = { expert_id: input.expert_id ?? '', prompt: '', version: String(revision), available: true, rules: [], skills: [], connectors: [] as AgentConnector[], issues: [] as any[] }
      if (active) {
        const id = input.connector_bindings?.[connectorId], choices = connector().credentials!
        const chosen = id ? choices.find(c => c.id === id) : choices.length === 1 ? choices[0] : undefined
        if (id && !chosen) return res.writeHead(403).end(JSON.stringify({ error: { code: 'authorization_required', message: 'Credential unavailable' } }))
        if (!chosen) { result.available = false; result.issues.push({ connector_id: connectorId, code: choices.length ? 'credential_selection_required' : 'authorization_required', blocking: true }) }
        else result.connectors.push({ ...connector(), credentials: undefined, credential_id: chosen.id, authorization_status: 'authorized', tools: input.expert_id ? chosen.tools.filter(t => t.name === 'read') : chosen.tools, tools_version: String(bRevision), mcp_gateway: chosen.mcp_gateway, required: Boolean(input.expert_id) })
      }
      return json(result)
    }
    const kind = req.url?.split('/').at(-1)
    if (kind === 'skills' || kind === 'rules') return json({ version: '1', [kind]: [] })
    res.writeHead(404).end('{}')
  })
  await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve))
  url = 'http://127.0.0.1:' + (server.address() as { port: number }).port
  const api = new AgentApi(url, async () => 'access-token'), resources = new ResourceSync({ userId: owner, profileDir: profile, api })
  const config = new ConfigSync({ api, userId: owner, deviceName: 'fixture', resources, keys: { get: () => ({ id: 'key', api_key: 'invocation-key', key_prefix: 'test', scopes: ['model:invoke', 'mcp:invoke'], expires_at: null }), set: async () => {} } })
  // 模型目录不随构造自动拉取；和 runtime-harness 一样先刷新一次，否则 session/new 会报 model_unavailable
  await config.refresh()
  await config.refresh()
  const runtime = new Runtime({ profileDir: profile, engine: new OhmyagentEngine({ bin: binary, profileDir: profile }), local: new LocalConfig(profile, Buffer.alloc(32)), configSync: config, resourceSync: resources })
  const connection = acp.client({ name: 'credential-test' }).connect(runtime.app)
  const call = <T,>(method: string, params: unknown) => connection.agent.request<T>(method, params)
  t.after(async () => { connection.close(); await runtime.shutdown(); server.closeAllConnections(); await new Promise<void>(resolve => server.close(() => resolve())); rmSync(profile, { recursive: true, force: true }) })
  const key = 'mcp/' + connectorName(connectorId)
  const create = (extra: Record<string, unknown> = {}) => call<{ sessionId: string }>('session/new', { cwd: profile, mcpServers: [], _meta: { model: 'model', ...extra } })
  const enable = { kind: 'resource', id: key, enabled: true }
  const bind = (credentialId: string) => ({ kind: 'connector_credential', connectorId, credentialId })
  const prompt = (id: string) => call('session/prompt', { sessionId: id, prompt: [{ type: 'text', text: 'Check current tools.' }] })
  const state = (id: string) => call<SessionResourceState>('_monkeyai/session/resources', { sessionId: id })
  const sync = async () => { revision++; await call('_monkeyai/config/sync', {}) }
  const waitTool = async (id: string, name: string) => {
    for (let i = 0; i < 150; i++) {
      if ((await state(id)).snapshot?.items.some(item => item.kind === 'tool' && item.name === name && item.available)) return
      await new Promise(resolve => setTimeout(resolve, 20))
    }
    assert.fail('Tool was not discovered: ' + name + ' ' + JSON.stringify(await state(id)))
  }
  await assert.rejects(create({ resourceChanges: [enable] }), 'zero credentials must block an explicitly selected connection')
  count = 1; await sync()
  const first = await create()
  assert.equal((await state(first.sessionId)).preferences.connector_bindings[connectorId], a, 'one credential is selected and persisted')
  count = 2; await sync()
  assert.equal((await state(first.sessionId)).preferences.connector_bindings[connectorId], a, 'a new credential does not replace the saved selection')
  await assert.rejects(create({ resourceChanges: [enable] }), 'multiple credentials require explicit selection')
  const reader = await create({ profile: expertId, resourceChanges: [bind(a)] })
  const second = await create({ resourceChanges: [bind(b)] })
  await waitTool(reader.sessionId, 'read')
  const beforeReader = modelRequests.length
  await prompt(reader.sessionId)
  assert.ok(!modelRequests[beforeReader + 1].tools.some((tool: any) => tool.function?.name?.startsWith('mcp__')), 'search alone does not load the connector schema')
  const readerTools = modelRequests.at(-1).tools.map((t: any) => t.function?.name ?? t.name).filter((n: string) => n.startsWith('mcp__'))
  assert.equal(readerTools.length, 1, 'the expert loads only its permitted connector tool'); assert.match(readerTools[0], /__read$/)
  await assert.rejects(call('_monkeyai/session/resources/set', { sessionId: reader.sessionId, change: { ...enable, enabled: false } }), 'required expert connections cannot be disabled')
  await prompt(second.sessionId); await waitTool(second.sessionId, 'delete')
  bRevision++; await sync(); await waitTool(second.sessionId, 'fresh')
  await prompt(second.sessionId)
  const latest = JSON.stringify(modelRequests.at(-1).tools.filter((tool: any) => tool.function?.name?.startsWith('mcp__' + connectorName(connectorId) + '__')))
  assert.match(latest, /Updated personal schema/); assert.match(latest, /__fresh/); assert.doesNotMatch(latest, /__delete/)
  assert.ok(gatewayPaths.some(path => path.endsWith('/' + a))); assert.ok(gatewayPaths.some(path => path.endsWith('/' + b)))
  await connection.agent.request('session/close', { sessionId: reader.sessionId })
  revokedA = true; await sync()
  await call('session/load', { sessionId: reader.sessionId, cwd: profile, mcpServers: [] })
  assert.equal((await state(reader.sessionId)).preferences.connector_bindings[connectorId], a)
  const before = modelRequests.length
  await assert.rejects(prompt(reader.sessionId)); assert.equal(modelRequests.length, before, 'a revoked selection never sends a model request using the remaining credential')
  await call('_monkeyai/session/resources/set', { sessionId: reader.sessionId, change: bind(b) })
  await prompt(reader.sessionId)
  assert.equal((await state(reader.sessionId)).preferences.connector_bindings[connectorId], b)
  const meta = readFileSync(join(profile, 'runtime/sessions', reader.sessionId, 'meta.json'), 'utf8')
  assert.ok(meta.includes(b)); assert.ok(!meta.includes('invocation-key') && !meta.includes('access-token'))
  assert.ok(resolutions.some(input => input.connector_bindings?.[connectorId] === a) && resolutions.some(input => input.connector_bindings?.[connectorId] === b))
})
