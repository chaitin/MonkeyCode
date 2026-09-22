import { resourceFolder } from '../store/resource-paths.ts'
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { EventEmitter } from 'node:events'
import { createHash, randomUUID } from 'node:crypto'
import { existsSync, mkdtempSync, readFileSync, realpathSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createRequire } from 'node:module'
import * as acp from '@agentclientprotocol/sdk'
import { Runtime } from '../runtime.ts'
import type { Engine, EngineCreateSessionParams, EngineResourceConfig } from '../engines/types.ts'
import { LocalConfig } from '../store/local-config.ts'
import { AgentApi } from './api.ts'
import { ConfigSync } from '../sync/config-sync.ts'
import { connectorName, ResourceSync } from '../sync/resources.ts'
import { createSkillPackage } from '../store/skill-package.ts'

const webRequire = createRequire(new URL('../../../../apps/web/package.json', import.meta.url))
const ts = webRequire('typescript'),
  { create } = webRequire('zustand')
const storeCode = ts.transpileModule(readFileSync(new URL('../../../../apps/web/src/features/settings/store.ts', import.meta.url), 'utf8'), {
  compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
}).outputText

// Real UI store → ACP → runtime → HTTP adapter → catalog refresh → engine configuration.
test('server resource edits refresh the client, preserve conflicts, and supply authenticated MCP connections to the engine', async (t) => {
  const root = mkdtempSync(join(tmpdir(), 'monkeyai-resource-flow-'))
  const owner = randomUUID(),
    recipient = randomUUID(),
    modelId = randomUUID(),
    skillId = randomUUID(),
    connectorId = randomUUID(),
    credentialId = randomUUID()
  const expertId = randomUUID(),
    unavailableExpertId = randomUUID()
  const recipientUser = { id: recipient, name: '共享用户', email: 'recipient@example.test' }
  const rules = new Map<string, any>()
  const connectorShares = new Set<string>(), expertShares = new Set<string>(), ruleShares = new Set<string>()
  const grantsFor = (ids: Set<string>) => [...ids].map((user_id) => ({ user_id, usage_requirement: 'optional' }))
  const usersFor = (ids: Set<string>) => ids.has(recipient) ? [recipientUser] : []
  let connectorRevision = 1, expertRevision = 1
  const skill = createSkillPackage({ name: 'sample-skill', description: 'A server skill', content: 'Read the project.' })
  const hash = createHash('sha256').update(skill).digest('hex')
  let connectorAuthorized = false,
    omitRuleEtag = false,
    deletedConnector = false,
    releaseWrite: (() => void) | null = null,
    holdWrite = false
  const requestMethods: string[] = []
  t.mock.method(globalThis, 'fetch', async (url: string, options: RequestInit = {}) => {
    const path = new URL(url).pathname,
      method = options.method ?? 'GET',
      headers = new Headers(options.headers)
    requestMethods.push(`${method} ${path}`)
    assert.equal(headers.get('authorization'), 'Bearer access-token')
    const connectors = deletedConnector
      ? []
      : [
          {
            id: connectorId,
            name: 'Shared service',
            ownership_type: 'user',
            user: { id: owner, name: 'Owner' },
            revision: connectorRevision,
            shared_users: usersFor(connectorShares),
            authorization_mode: 'independent',
            authorization_method: 'http_header',
            capabilities: ['catalog', 'invoke'],
            credentials: connectorAuthorized ? [{ id: credentialId, connector_id: connectorId, user: { id: owner, name: 'Owner' }, name: 'Work', revision: 1,
              authorization_status: 'authorized', connection_status: 'connected', tools: [{ name: 'read' }],
              mcp_gateway: { url: `https://server.invalid/mcp/connectors/${connectorId}/credentials/${credentialId}`, transport: 'streamable_http', authentication: 'api_key', required_scope: 'mcp:invoke' },
            }] : [],
          },
        ]
    if (path === '/api/v1/models')
      return Response.json({
        version: 'models-v1',
        models: [
          {
            id: modelId,
            model: 'wire-model',
            display_name: 'Model',
            ownership_type: 'system',
            user: { id: owner, name: 'Owner' },
            protocol: 'openai_responses',
            context_window_tokens: 32000,
            max_output_tokens: 2000,
            supports_vision: false,
            credit_multiplier: 1,
          },
        ],
        model_gateway: { base_url: 'https://server.invalid/v1', authentication: 'api_key' },
      })
    if (path === '/api/v1/rules' && method === 'GET') {
      const items = [...rules.values()].map((rule) => ({ ...rule, sha256: String(rule.revision), required: false }))
      return Response.json({ version: JSON.stringify(items), rules: items })
    }
    if (path === '/api/v1/skills/tags') return Response.json({ version: 'tags-v1', tags: [{ id: 'tag', name: 'From the tags API' }] })
    if (path === '/api/v1/skills')
      return Response.json({
        version: 'skills-v1',
        skills: [
          {
            id: skillId,
            name: 'sample-skill',
            description: 'A server skill',
            ownership_type: 'user',
            user: { id: owner, name: 'Owner' },
            revision: 1,
            package_sha256: hash,
            download_path: `/api/v1/skills/${skillId}/package`,
            tags: [],
          },
        ],
      })
    if (path === `/api/v1/skills/${skillId}/package`) return new Response(new Uint8Array(skill))
    if (path === '/api/v1/experts')
      return Response.json({
        version: 'experts-' + expertRevision,
        experts: [expertId, unavailableExpertId].map((id) => ({
          id,
          name: 'Server expert',
          version: 'v1',
          ownership_type: id === expertId ? 'user' : 'system',
          user: { id: owner, name: 'Owner' },
          revision: expertRevision,
          ...(id === expertId ? { shared_users: usersFor(expertShares) } : {}),
          manifest_path: `/api/v1/experts/${id}/manifest`,
          available: id === expertId,
          issues: [],
        })),
      })
    if (path === `/api/v1/experts/${expertId}`) return Response.json({
      id: expertId, name: 'Server expert', ownership_type: 'user', user: { id: owner, name: 'Owner' }, revision: expertRevision,
      grants: grantsFor(expertShares), shared_users: usersFor(expertShares),
    })
    if (path.startsWith('/api/v1/experts/') && path.endsWith('/manifest'))
      return Response.json({
        expert_id: path.split('/')[4],
        name: 'Server expert',
        version: 'v1',
        prompt: 'Expert instructions',
        default_model_id: modelId,
        rules: [],
        skills: [],
        connectors: [],
        available: !path.includes(unavailableExpertId),
        issues: [],
      })
    if (path === '/api/v1/connectors') return Response.json({ version: JSON.stringify(connectors), connectors })
    if (path === '/api/v1/resources/resolve') {
      const input = JSON.parse(options.body as string)
      if (input.connector_bindings?.[connectorId] && !connectorAuthorized) return new Response(null, { status: 404 })
      const chosen = input.connector_ids?.includes(connectorId) && connectorAuthorized ? [{ ...connectors[0], ...connectors[0].credentials[0], id: connectorId, credential_id: credentialId }] : []
      return Response.json({ expert_id: input.expert_id ?? '', prompt: '', version: 'resolved', available: true, rules: [], skills: [], connectors: chosen, issues: [] })
    }
    if (path === `/api/v1/connectors/${connectorId}/credentials` && method === 'POST') {
      connectorAuthorized = true
      return Response.json({ id: credentialId, connector_id: connectorId, user: { id: owner, name: 'Owner' }, name: 'Work', revision: 1, authorization_status: 'authorized', connection_status: 'unknown' }, { headers: { etag: '"1"' } })
    }
    if (path === `/api/v1/connectors/${connectorId}/credentials/${credentialId}` && method === 'DELETE') {
      assert.equal(headers.get('if-match'), '"1"')
      connectorAuthorized = false
      return new Response(null, { status: 204 })
    }
    if (path === `/api/v1/connectors/${connectorId}`) {
      if (method === 'DELETE') {
        assert.equal(headers.get('if-match'), `"${connectorRevision}"`)
        deletedConnector = true
        return new Response(null, { status: 204 })
      }
      return Response.json({ ...connectors[0], grants: grantsFor(connectorShares) }, { headers: { etag: `"${connectorRevision}"` } })
    }
    if (path === '/api/v1/resources/shares') {
      const body = JSON.parse(options.body as string)
      assert.deepEqual(Object.keys(body).sort(), ['resources', 'user_ids'])
      assert.equal(body.resources.length, 1, 'sharing must not automatically grant access to dependencies')
      const type = body.resources[0].type
      assert.ok(type === 'connector' || type === 'expert' || type === 'rule')
      if (type !== 'rule') assert.equal(body.resources[0].id, type === 'connector' ? connectorId : expertId)
      else assert.ok(rules.has(body.resources[0].id))
      const ids = type === 'connector' ? connectorShares : type === 'expert' ? expertShares : ruleShares
      for (const id of body.user_ids) method === 'POST' ? ids.add(id) : ids.delete(id)
      if (type === 'connector') connectorRevision++
      else if (type === 'expert') expertRevision++
      return new Response(null, { status: 204 })
    }
    if (path === '/api/v1/rules' && method === 'POST') {
      if (holdWrite)
        await new Promise<void>((resolve) => {
          releaseWrite = resolve
        })
      const item = { ...JSON.parse(options.body as string), id: randomUUID(), revision: 1, ownership_type: 'user', user: { id: owner, name: 'Owner' }, grants: [] }
      rules.set(item.id, item)
      return Response.json(item, { status: 201, headers: { etag: '"1"' } })
    }
    if (path.startsWith('/api/v1/rules/')) {
      const id = path.split('/').at(-1)!,
        item = rules.get(id)
      if (!item) return new Response(null, { status: 404 })
      if (method !== 'GET' && headers.get('if-match') !== `"${item.revision}"`) return new Response(null, { status: 412 })
      if (method === 'DELETE') {
        rules.delete(id)
        return new Response(null, { status: 204 })
      }
      if (method === 'PUT') Object.assign(item, JSON.parse(options.body as string), { revision: item.revision + 1 })
      return Response.json({ ...item, grants: grantsFor(ruleShares), shared_users: usersFor(ruleShares) },
        { headers: omitRuleEtag && method === 'GET' ? {} : { etag: `"${item.revision}"` } })
    }
    throw new Error(`Unexpected fixture request: ${method} ${path}`)
  })
  const api = new AgentApi('https://server.invalid', async () => 'access-token')
  const resources = new ResourceSync({ userId: owner, profileDir: root, api })
  const sync = new ConfigSync({
    api,
    resources,
    userId: owner,
    deviceName: 'test',
    keys: { get: () => ({ id: 'key', api_key: 'gateway-secret', key_prefix: 'prefix', scopes: ['model:invoke', 'mcp:invoke'], expires_at: null }), set: async () => {} },
  })
  await sync.refresh()
  const calls: EngineCreateSessionParams[] = []
  const resourceConfigs = new Map<string, EngineResourceConfig>()
  const info = { name: 'test', version: '1', protocolVersion: '1', capabilities: [] }
  const engine = Object.assign(new EventEmitter(), {
    info,
    start: async () => info,
    stop: async () => {},
    listExperts: async () => [],
    destroySession: async () => {},
    createSession: async (params: EngineCreateSessionParams) => {
      calls.push(params)
      const sessionId = randomUUID()
      resourceConfigs.set(sessionId, params.resourceConfig)
      return { sessionId, model: 'wire-model', expertId: params.expertId, contextWindow: 32000, resources: { revision: params.resourceConfig.revision, state_version: 1, items: [] } }
    },
    updateResources: async (id: string, config: EngineResourceConfig) => { resourceConfigs.set(id, config) },
    listResources: async (id: string) => ({ revision: resourceConfigs.get(id)!.revision, state_version: resourceConfigs.get(id)!.revision + 1, items: [] }),
    switchModel: async () => ({ model: 'wire-model', contextWindow: 32000 }),
  }) as unknown as Engine
  const runtime = new Runtime({ engine, profileDir: root, local: new LocalConfig(root, Buffer.alloc(32, 1)), configSync: sync, resourceSync: resources })
  const connection = acp.client({ name: 'resource-ui' }).connect(runtime.app)
  t.after(async () => {
    connection.close()
    await runtime.shutdown()
    rmSync(root, { recursive: true, force: true })
  })
  await connection.agent.request(acp.methods.agent.initialize, { protocolVersion: acp.PROTOCOL_VERSION, clientCapabilities: {} })
  const module = { exports: {} as any }
  new Function('require', 'exports', 'module', storeCode)((name: string) => (name === 'zustand' ? { create } : { connect: async () => connection.agent }), module.exports, module)
  const store = module.exports.useSettings
  await store.getState().load()
  assert.equal(store.getState().config.server.skills[0].ready, false, 'reading the catalog never downloads skills')
  assert.equal(requestMethods.includes('GET /api/v1/skills/tags'), false, 'tags are requested on demand')
  assert.deepEqual(await store.getState().getSkillTags(), { version: 'tags-v1', tags: [{ id: 'tag', name: 'From the tags API' }] })
  assert.equal(requestMethods.includes('GET /api/v1/skills/tags'), true)
  await connection.agent.request('_monkeyai/config/experts/set', { experts: [{ id: 'local-reviewer', name: 'Local reviewer', description: '', prompt: 'Review with the selected skill.', default_model: '', builtin_tools: {}, skill_ids: ['skill/server/' + skillId], rule_ids: [], connectors: [] }] })
  await store.getState().load()
  assert.ok(store.getState().config.expertSummaries.some((expert: { id: string }) => expert.id === 'local-reviewer'), 'local experts remain selectable before their remote dependencies download')
  await connection.agent.request(acp.methods.agent.session.new, { cwd: root, mcpServers: [], _meta: { profile: 'local-reviewer' } })
  assert.ok(calls.at(-1)!.resourceConfig.experts.some(expert => expert.id === 'local-reviewer' && expert.enabled), 'selecting the local role prepares its remote skill dependency')
  await resources.ensureSkill(skillId)
  for (const expert of resources.serverExperts().filter(e => e.available)) await resources.ensureExpert(expert.id)
  await store.getState().syncNow()
  assert.equal(store.getState().config.server.skills[0].ready, true)
  const skillFolder = join(resourceFolder(root, 'skills', 'mine', skillId), hash)
  const importSources = await connection.agent.request('_monkeyai/resources/skills/discover', { paths: [join(skillFolder, '..'), skillFolder] })
  assert.deepEqual(importSources, [{ path: realpathSync(skillFolder), name: hash, skillName: 'sample-skill', description: 'A server skill', fileCount: 1 }])
  assert.deepEqual(await store.getState().getSkillContent(skillId), { content: 'Read the project.' })
  assert.equal(requestMethods.includes(`GET /api/v1/skills/${skillId}/manifest`), false)
  assert.equal(store.getState().config.server.experts.length, 2)
  assert.equal(store.getState().config.server.experts[0].prompt, 'Expert instructions')
  assert.equal(
    store.getState().config.experts.some((expert: { id: string }) => expert.id === unavailableExpertId),
    false,
  )
  assert.ok(store.getState().config.experts.some((expert: { id: string }) => expert.id === expertId))
  await connection.agent.request(acp.methods.agent.session.new, { cwd: root, mcpServers: [], _meta: { profile: expertId } })
  const expertPath = calls.at(-1)!.resourceConfig.experts.find(e => e.id === expertId)!.path
  const expertPackage = JSON.parse(readFileSync(join(expertPath, 'expert.json'), 'utf8'))
  assert.equal(readFileSync(join(expertPath, expertPackage.prompt_file), 'utf8'), 'Expert instructions')
  assert.match(readFileSync(join(skillFolder, 'SKILL.md'), 'utf8'), /Read the project/)

  const created = await store.getState().saveResource('rule', { name: 'Rule', content: 'Original' })
  assert.equal(store.getState().config.server.rules[0].id, created.resource.id)
  const edited = await store.getState().saveResource('rule', { name: 'Rule', content: 'Updated' }, created.resource.id, created.etag)
  assert.equal(existsSync(join(root, 'runtime', 'ohmyagent', 'AGENTS.md')), false)
  await assert.rejects(store.getState().saveResource('rule', { name: 'Rule', content: 'Old draft' }, created.resource.id, created.etag), /HTTP 412/)
  assert.equal(store.getState().config.server.rules[0].content, 'Updated')
  assert.deepEqual(await store.getState().getRecipients('rule', created.resource.id), [])
  await store.getState().shareResource('rule', created.resource.id, [recipient])
  assert.deepEqual(await store.getState().getRecipients('rule', created.resource.id), [recipientUser], '规则共享和其它资源走同一条授权通路')
  await store.getState().shareResource('rule', created.resource.id, [recipient], true)
  assert.deepEqual(await store.getState().getRecipients('rule', created.resource.id), [])
  await assert.rejects(store.getState().getRecipients('provider' as 'rule', created.resource.id), /cannot be shared/)
  omitRuleEtag = true
  await assert.rejects(store.getState().getResource('rule', created.resource.id), /resource_revision_unavailable/)
  omitRuleEtag = false
  await assert.rejects(store.getState().deleteResource('rule', created.resource.id, created.etag), /HTTP 412/)
  await store.getState().deleteResource('rule', created.resource.id, edited.etag)
  assert.deepEqual(store.getState().config.server.rules, [])

  for (const [kind, resourceId, directory] of [['connector', connectorId, 'connectors'], ['expert', expertId, 'experts']] as const) {
    await store.getState().shareResource(kind, resourceId, [recipient])
    assert.deepEqual(await store.getState().getRecipients(kind, resourceId), [recipientUser])
    const item = store.getState().config.server[directory].find((item: { id: string }) => item.id === resourceId)
    assert.equal(item.user?.id, owner)
    assert.deepEqual(item.shared_users, [recipientUser])
    if (kind === 'expert') assert.deepEqual(store.getState().config.experts.find((item: { id: string }) => item.id === expertId).shared_users, [recipientUser])
    await store.getState().shareResource(kind, resourceId, [recipient], true)
    assert.deepEqual(await store.getState().getRecipients(kind, resourceId), [])
    assert.deepEqual(store.getState().config.server[directory].find((item: { id: string }) => item.id === resourceId).shared_users, [])
  }

  const createSession = () => connection.agent.request(acp.methods.agent.session.new, { cwd: root, mcpServers: [], _meta: { model: modelId } })
  await createSession()
  assert.deepEqual(calls.at(-1)?.resourceConfig.mcp_config.servers, [])
  await connection.agent.request(acp.methods.agent.session.new, { cwd: root, mcpServers: [], _meta: { profile: expertId } })
  assert.equal(calls.at(-1)?.expertId, expertId)
  await store.getState().createCredential(connectorId, { name: 'Work', http_headers: { Authorization: 'Bearer upstream-secret' } })
  assert.equal(store.getState().needsRestart, false)
  await createSession()
  const mounted = calls.at(-1)!.resourceConfig.mcp_config.servers[0]
  assert.match(mounted.headers!['X-MonkeyAI-Resource-Version'], /^[a-f0-9]{64}$/)
  assert.deepEqual([{ ...mounted, headers: { Authorization: mounted.headers!.Authorization } }], [
    {
      name: connectorName(connectorId),
      transport: 'streamable-http',
      url: `https://server.invalid/mcp/connectors/${connectorId}/credentials/${credentialId}`,
      headers: { Authorization: 'Bearer gateway-secret' },
      connector: { id: connectorId, provider: connectorId },
      tool_filter: { whitelist: ['read'] },
      enabled: true,
      tool_states: {},
    },
  ])
  assert.equal(JSON.stringify(store.getState().config).includes('gateway-secret'), false)
  assert.equal(JSON.stringify(store.getState().config).includes('upstream-secret'), false)
  await store.getState().revokeCredential(connectorId, credentialId, '"1"')
  await createSession()
  assert.deepEqual(calls.at(-1)?.resourceConfig.mcp_config.servers, [])
  await store.getState().deleteResource('connector', connectorId, `"${connectorRevision}"`)
  assert.deepEqual(store.getState().config.server.connectors, [])

  holdWrite = true
  const pending = store.getState().saveResource('rule', { name: 'Late old account', content: 'Old data' })
  for (let i = 0; !releaseWrite && i < 100; i++) await new Promise((resolve) => setTimeout(resolve, 1))
  assert.ok(releaseWrite)
  store.getState().reset()
  releaseWrite!()
  await assert.rejects(pending, /Account changed/)
  assert.equal(store.getState().config, null)
  assert.ok(requestMethods.includes('POST /api/v1/resources/shares'))
  assert.ok(requestMethods.includes('DELETE /api/v1/resources/shares'))
})
