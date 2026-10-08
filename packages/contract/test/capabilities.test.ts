import { test } from 'node:test'
import assert from 'node:assert/strict'
import { writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { runtimeCapabilityUrl } from '@monkeyai/protocol'
import { expectGolden } from '../src/golden.ts'
import { client, http, newSession, prompt, PROTOCOL_VERSION, scenario, transcript } from '../src/harness.ts'
import { WEB_ORIGIN } from '../src/launch.ts'
import { startMcpServer } from '../src/mcp-server.ts'

// 能力协议（docs/RUNTIME-ARCHITECTURE.md 第 4 节）：注册与校验、会话点名能力后的生命周期请求（creating 的负载并进会话）、
// 能力按会话 id 找回上下文、界面经 /cap 调能力的界面服务、装进引擎的服务与规则，以及注销。

const CAPABILITY = 'contract'

test('a capability registers, follows a session through its lifecycle, and serves the page through /cap', { timeout: 60_000 }, async (t) => {
  const { rt, n } = await scenario(t)
  const mcp = await startMcpServer(['echo', 'ui_echo'])
  t.after(() => mcp.close())
  n.literal(mcp.base, '<capability>')
  const manifest = {
    schema_version: 1,
    kind: 'capability',
    id: CAPABILITY,
    version: '1.0.0',
    provides: {
      mcp: [
        { name: 'contract-tools', url: mcp.base + '/mcp/tools', headers: { 'x-capability-secret': 'registered-header' }, agent: true, tools: ['echo'] },
        { name: 'contract-ui', url: mcp.base + '/mcp/ui', headers: { 'x-capability-secret': 'registered-header' }, tools: ['ui_echo'] },
      ],
    },
    lifecycle: true,
    session: { profiles: { default: { rules: [{ id: 'task', path: '${cwd}/${capability.taskFile}' }], preload_tools: ['echo'] } } },
  }

  const capability = await client(rt, { capability: true })
  capability.handle('_monkeyai/capability/session', (request) => {
    if (request.phase !== 'creating') return {}
    writeFileSync(join(request.cwd as string, 'TASK.md'), '# 任务\n')
    return { payload: { taskFile: 'TASK.md', createdBy: 'capability' } }
  })
  await capability.call('_monkeyai/capabilities/register', { manifest: { ...manifest, id: 'Bad Id' } })
  await capability.call('_monkeyai/capabilities/register', { manifest })

  const page = await client(rt, { origin: WEB_ORIGIN })
  await page.call('_monkeyai/capabilities/list', {})
  const sessionId = await newSession(page, rt, { capabilities: { [CAPABILITY]: { taskFile: 'IGNORED.md', note: '页面给的负载' } } })
  const phases = () => capability.requests('_monkeyai/capability/session').map((request) => request.phase)
  await capability.until(() => phases().includes('active'), 'active phase')
  await capability.call('_monkeyai/session/workspace', { sessionId })
  await prompt(page, sessionId, 'echo:用一下能力')

  const call = await http(runtimeCapabilityUrl(rt.endpoint, 'contract-ui'), {
    method: 'POST',
    headers: { authorization: `Bearer ${rt.endpoint.token}`, origin: WEB_ORIGIN, cookie: 'session=page', 'content-type': 'application/json', accept: 'application/json, text/event-stream' },
    body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: 'ui_echo', arguments: { text: '界面调用' } } }),
  })
  assert.equal(call.status, 200)

  await page.call('session/close', { sessionId })
  await capability.until(() => phases().includes('closed'), 'closed phase')
  await page.call('session/delete', { sessionId })
  await capability.until(() => phases().includes('released'), 'released phase')
  // 删除的广播先于页面拿到应答写进能力的连接，但要等它真的到了，之后发出的注销才排在它后面
  await capability.until(() => capability.notifications('_monkeyai/session/deleted').length > 0, 'deleted broadcast')
  await capability.call('_monkeyai/capabilities/unregister', { id: CAPABILITY })
  await page.call('_monkeyai/capabilities/list', {})

  // 引擎看到的：建会话时装进去的服务（带会话头）与能力规则
  const created = rt.engineLog().filter((entry) => entry.direction === 'in' && entry.message.method === 'session/create').map((entry) => entry.message.params as Record<string, unknown>)
  expectGolden('capability-lifecycle', {
    capability: transcript(capability, n),
    page: transcript(page, n),
    pageCall: { status: call.status, body: n.value(JSON.parse(call.body)) },
    proxied: n.value(mcp.requests.filter((request) => request.path === '/mcp/ui')),
    engineSessionConfig: n.value(created.map((params) => ({ resource_config: params.resource_config, mcp: params.mcp_servers }))),
  })
})

// 能力进程的身份只认不带 Origin 的本机连接：页面拿着连接 token 也不能自称能力进程，网关密钥与凭据操作到不了 renderer
test('a page connection cannot claim the capability role', { timeout: 60_000 }, async (t) => {
  const { rt } = await scenario(t, { account: false })
  const page = await rt.connect({ origin: WEB_ORIGIN })
  const refused = await page.call('initialize', { protocolVersion: PROTOCOL_VERSION, clientCapabilities: { _meta: { role: 'capability' } } })
  assert.deepEqual('error' in refused ? refused.error.data : null, { reason: 'capability_role_not_allowed' })
  await page.request('initialize', { protocolVersion: PROTOCOL_VERSION, clientCapabilities: {} })
  const key = await page.call('_monkeyai/gateway/image-model', {})
  assert.deepEqual('error' in key ? key.error.data : null, { reason: 'capability_only' })
  // 不带 Origin 的本机连接（main、能力进程）照常
  const capability = await client(rt, { capability: true })
  const allowed = await capability.call('_monkeyai/gateway/image-model', {})
  assert.ok('result' in allowed, JSON.stringify(allowed))
})
