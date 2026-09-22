import { installSkill } from '../test-helpers/skills.ts'
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { createServer, type ServerResponse } from 'node:http'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import * as acp from '@agentclientprotocol/sdk'
import type { SessionHistoryPage, SessionResourceState } from '@monkeyai/protocol'
import { Runtime } from '../runtime.ts'
import { OhmyagentEngine } from '../engines/ohmyagent/engine.ts'
import type { EngineResourceConfig } from '../engines/types.ts'
import { LocalConfig } from '../store/local-config.ts'
import { setExperts } from '../engines/ohmyagent/config.ts'
import { ConfigSync } from '../sync/config-sync.ts'
import { ResourceSync } from '../sync/resources.ts'
import { AgentApi } from './api.ts'

const platform = ({ darwin: 'mac', win32: 'win', linux: 'linux' } as Record<string, string>)[process.platform]
const binary = fileURLToPath(new URL(`../../../../apps/desktop/resources/bin/${platform}-${process.arch}/ohmyagent${process.platform === 'win32' ? '.exe' : ''}`, import.meta.url))
const teamId = '11111111-1111-4111-8111-111111111111'
const personalId = '22222222-2222-4222-8222-222222222222'
const optionalId = '33333333-3333-4333-8333-333333333333'
const personalKey = 'rule/server/' + personalId
const optionalKey = 'rule/server/' + optionalId

function systemRules(request: any): string {
  return JSON.stringify(request.messages.filter((message: any) => ['system', 'developer'].includes(message.role)))
}

function lastUser(request: any): string {
  const content = request.messages.filter((m: any) => m.role === 'user').at(-1)?.content
  return typeof content === 'string' ? content : (content ?? []).map((b: any) => b.text ?? '').join('')
}

function replyModel(response: ServerResponse, readFile?: string): void {
  response.setHeader('Content-Type', 'text/event-stream')
  const delta = readFile ? { role: 'assistant', tool_calls: [{ index: 0, id: 'read-rules-input', type: 'function', function: { name: 'Read', arguments: JSON.stringify({ file_path: readFile }) } }] } : { role: 'assistant', content: 'done' }
  response.write('data: ' + JSON.stringify({ id: 'rules', choices: [{ index: 0, delta, finish_reason: null }] }) + '\n\n')
  response.end('data: ' + JSON.stringify({ id: 'rules', choices: [{ index: 0, delta: {}, finish_reason: readFile ? 'tool_calls' : 'stop' }] }) + '\n\ndata: [DONE]\n\n')
}

test('required rules reach every real model turn while optional team and personal choices stay isolated and persistent', { timeout: 30000 }, async t => {
  if (!existsSync(binary)) { if (process.env.MONKEYAI_REQUIRE_ENGINE) assert.fail('Bundled engine is required'); t.skip('Bundled engine is unavailable'); return }
  const profile = mkdtempSync(join(tmpdir(), 'monkeyai-rules-'))
  const requests: any[] = []
  let runtime: Runtime | undefined, stopClient = () => {}, stopCatalog = () => {}
  let url = '', version = 1, team = 'TEAM_RULE_V1', unavailable = true
  let holdNextRequest = false, heldResponse: ServerResponse | undefined, receivedRunningRequest!: () => void
  const runningRequestReceived = new Promise<void>(resolve => { receivedRunningRequest = resolve })
  const server = createServer(async (request, response) => {
    if (request.url === '/v1/chat/completions') {
      let body = ''; for await (const chunk of request) body += chunk
      const parsed = JSON.parse(body)
      if (!parsed.stream) return response.end(JSON.stringify({ choices: [{ message: { role: 'assistant', content: 'Rules test' }, finish_reason: 'stop' }] }))
      if (Array.isArray(parsed.tools)) requests.push(parsed)
      if (holdNextRequest && lastUser(parsed) === 'RUNNING_RULE_UPDATE') {
        holdNextRequest = false
        heldResponse = response
        receivedRunningRequest()
        return
      }
      replyModel(response)
      return
    }
    const kind = new URL(request.url!, 'http://fixture.invalid').pathname.split('/').at(-1)
    response.setHeader('Content-Type', 'application/json')
    if (kind === 'models') return response.end(JSON.stringify({ version: '1', model_gateway: { base_url: url + '/v1', authentication: 'api_key' }, models: [{ id: 'rule-model', model: 'rule-model', display_name: 'Rule model', protocol: 'openai_chat_completions', ownership_type: 'system', user: { id: '', name: 'Owner' }, context_window_tokens: 32000, max_output_tokens: 1000, supports_vision: false, credit_multiplier: 1 }] }))
    if (kind === 'rules') {
      if (unavailable) return response.writeHead(503).end('{}')
      return response.end(JSON.stringify({ version: String(version), rules: [
        ...(team ? [
          { id: teamId, name: 'Team rule', content: team, sha256: 'team-' + version, ownership_type: 'system', required: true },
          { id: optionalId, name: 'Optional team rule', content: 'OPTIONAL_TEAM_BODY', sha256: 'optional', ownership_type: 'system', required: false },
        ] : []),
        { id: personalId, name: 'My rule', content: 'PERSONAL_RULE', sha256: 'personal', ownership_type: 'user', user: { id: 'owner', name: 'Owner' }, required: false },
      ] }))
    }
    if (['skills', 'experts', 'connectors'].includes(kind ?? '')) return response.end(JSON.stringify({ version: '1', [kind!]: [] }))
    response.writeHead(404).end('{}')
  })
  t.after(async () => {
    heldResponse?.destroy()
    try { stopClient(); await runtime?.shutdown() }
    finally { stopCatalog(); server.closeAllConnections(); await new Promise<void>(resolve => server.close(() => resolve())); rmSync(profile, { recursive: true, force: true }) }
  })
  await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve))
  url = 'http://127.0.0.1:' + (server.address() as { port: number }).port
  const api = new AgentApi(url, async () => 'access-token')
  const resources = new ResourceSync({ userId: 'owner', profileDir: profile, api })
  const config = new ConfigSync({ api, userId: 'owner', deviceName: 'fixture', resources, keys: { get: () => ({ id: 'key', api_key: 'rules-gateway-secret', key_prefix: 'key', scopes: [], expires_at: null }), set: async () => {} } })
  stopCatalog = () => config.stop()
  await config.refresh()
  const local = new LocalConfig(profile, Buffer.alloc(32))
  for (const [folder, metadata, body] of [
    ['slash-proof', 'name: slash-proof\ndescription: Public slash test', 'SLASH_BODY_MARKER'],
    ['hidden-step', 'name: hidden-step\ndescription: Internal implementation step\nvisibility: internal\nowner: slash-proof', 'HIDDEN_SKILL_BODY'],
  ]) {
    installSkill(profile, '---\n' + metadata + '\n---\n' + body)
  }
  setExperts(profile, [{ id: 'reviewer', name: 'Reviewer', description: '', prompt: 'REVIEWER_PERSONA', default_model: '', builtin_tools: {}, skill_ids: [], rule_ids: [personalId], connectors: [] }])
  const engine = new OhmyagentEngine({ bin: binary, profileDir: profile })
  runtime = new Runtime({ profileDir: profile, engine, local, configSync: config, resourceSync: resources })
  const connection = acp.client({ name: 'rules-test' }).connect(runtime.app)
  const call = <T,>(method: string, params: unknown) => connection.agent.request<T>(method, params)
  stopClient = () => connection.close()
  const create = (extra: Record<string, unknown> = {}) => call<{ sessionId: string }>('session/new', { cwd: profile, mcpServers: [], _meta: { model: 'rule-model', ...extra } })
  const prompt = (sessionId: string, text: string) => call('session/prompt', { sessionId, prompt: [{ type: 'text', text }] })
  const first = await create()
  await assert.rejects(prompt(first.sessionId, 'NOT_SENT'), 'a missing initial rules catalog must not silently drop team rules')
  assert.equal(requests.length, 0)
  unavailable = false
  await call('_monkeyai/config/sync', {})
  const ruleDirectory = join(profile, 'runtime', 'ohmyagent', 'rules')
  const teamFile = join(ruleDirectory, 'team', teamId + '.md'), personalFile = join(ruleDirectory, 'user', personalId + '.md')
  assert.equal(readFileSync(teamFile, 'utf8'), 'TEAM_RULE_V1')
  assert.equal(readFileSync(personalFile, 'utf8'), 'PERSONAL_RULE', 'unselected personal rules are also synchronized to the shared library')
  const other = await create()
  const initial = await call<SessionResourceState>('_monkeyai/session/resources', { sessionId: first.sessionId })
  assert.deepEqual(initial.snapshot!.items.filter(item => item.kind === 'rule').map(item => [item.id, item.enabled, item.available]).sort(),
    [[personalKey, false, false], ['rule/server/' + teamId, true, true], [optionalKey, true, true]].sort(), 'team rules start on whether or not the server requires them')
  // 技能命令由前端按会话启用偏好从技能库本地算出，运行时只提供这两样输入：技能库视图标出可调用性和命令名，会话状态带启用偏好
  type LibrarySkill = { id: string; commandName?: string; invokable?: boolean }
  const skillEnabled = async (sessionId: string) => (await call<SessionResourceState>('_monkeyai/session/resources', { sessionId })).preferences.enabled['skill/local/slash-proof']
  let library: LibrarySkill[] = []
  for (let attempt = 0; attempt < 100; attempt++) {
    library = (await call<{ resourceSkills: LibrarySkill[] }>('_monkeyai/config/get', {})).resourceSkills
    if (library.some(skill => skill.id === 'skill/local/slash-proof')) break
    await new Promise(resolve => setTimeout(resolve, 10))
  }
  assert.deepEqual(library.filter(skill => skill.id.startsWith('skill/local/')).map(skill => [skill.id, skill.commandName, skill.invokable]).sort(),
    [['skill/local/hidden-step', 'hidden-step', false], ['skill/local/slash-proof', 'slash-proof', true]], 'only public skills are marked callable; the frontend hides the rest')
  assert.ok(!JSON.stringify(library).includes('SLASH_BODY_MARKER'), 'the library view does not expose skill bodies')
  assert.equal(await skillEnabled(first.sessionId) ?? false, false, 'skills default to unselected')
  await call('_monkeyai/session/resources/set', { sessionId: first.sessionId, change: { kind: 'resource', id: 'skill/local/slash-proof', enabled: true } })
  await call('_monkeyai/session/resources/set', { sessionId: other.sessionId, change: { kind: 'resource', id: 'skill/local/slash-proof', enabled: true } })
  const attachment = join(profile, 'slash-input.txt')
  writeFileSync(attachment, 'Input for the slash invocation.')
  await call('session/prompt', { sessionId: first.sessionId, prompt: [
    { type: 'text', text: '/slash-proof SLASH_USAGE_REQUEST' },
    { type: 'resource_link', name: 'slash-input.txt', uri: pathToFileURL(attachment).href },
  ] })
  const invocation = [...requests].reverse().find(request => lastUser(request).includes('SLASH_USAGE_REQUEST'))!
  assert.match(lastUser(invocation), /\[Skill: slash-proof\]/)
  assert.match(lastUser(invocation), /SLASH_BODY_MARKER/)
  assert.match(systemRules(invocation), /TEAM_RULE_V1/, 'slash expansion preserves the native system rules')
  assert.doesNotMatch(lastUser(invocation), /TEAM_RULE_V1|PERSONAL_RULE|conversation-rules/)
  assert.match(lastUser(invocation), /slash-input\.txt/, 'slash expansion retains the attached file reference')
  await call('_monkeyai/session/resources/set', { sessionId: first.sessionId, change: { kind: 'resource', id: 'skill/local/slash-proof', enabled: false } })
  assert.equal(await skillEnabled(first.sessionId), false)
  assert.equal(await skillEnabled(other.sessionId), true, 'disabling a skill only affects that session')
  const ask = async (sessionId: string, text: string) => {
    await prompt(sessionId, text)
    const request = [...requests].reverse().find(r => lastUser(r).startsWith(text))
    assert.ok(request, 'the real engine reached the mock model')
    return request
  }
  let request = await ask(first.sessionId, 'FIRST_DEFAULT')
  assert.match(systemRules(request), /TEAM_RULE_V1/)
  assert.match(systemRules(request), /OPTIONAL_TEAM_BODY/, 'a team rule the server does not require still applies by default')
  assert.doesNotMatch(systemRules(request), /PERSONAL_RULE/)
  await call('_monkeyai/session/resources/set', { sessionId: first.sessionId, change: { kind: 'resource', id: optionalKey, enabled: false } })
  request = await ask(first.sessionId, 'OPTIONAL_TEAM_OFF')
  assert.doesNotMatch(systemRules(request), /OPTIONAL_TEAM_BODY/, 'a rule the server leaves optional can be turned off for one conversation')
  assert.match(systemRules(request), /TEAM_RULE_V1/, 'turning it off leaves the required team rule in place')
  assert.match(systemRules(await ask(other.sessionId, 'OPTIONAL_TEAM_ELSEWHERE')), /OPTIONAL_TEAM_BODY/, 'that choice stays inside the conversation that made it')
  const choose = (sessionId: string, enabled: boolean) => call('_monkeyai/session/resources/set', { sessionId, change: { kind: 'resource', id: personalKey, enabled } })
  const updateResources = engine.updateResources.bind(engine)
  let delayRuleUpdate = true, applyingRule!: () => void, finishRuleUpdate!: () => void
  const ruleUpdateStarted = new Promise<void>(resolve => { applyingRule = resolve })
  const ruleUpdateAllowed = new Promise<void>(resolve => { finishRuleUpdate = resolve })
  t.mock.method(engine, 'updateResources', async (sessionId: string, config: EngineResourceConfig) => {
    if (delayRuleUpdate && sessionId === first.sessionId && config.rules.some(rule => rule.id === personalKey && rule.enabled)) {
      delayRuleUpdate = false
      applyingRule()
      await ruleUpdateAllowed
    }
    return updateResources(sessionId, config)
  })
  const changingRule = choose(first.sessionId, true)
  void changingRule.catch(() => {})
  try {
    await ruleUpdateStarted
    const applying = await call<SessionResourceState>('_monkeyai/session/resources', { sessionId: first.sessionId })
    assert.equal(applying.updating, true)
    assert.equal(applying.error, null, 'a pending selection is not reported as a native rule load failure')
  } finally { finishRuleUpdate() }
  await changingRule
  request = await ask(first.sessionId, 'PERSONAL_ON')
  assert.match(systemRules(request), /TEAM_RULE_V1/)
  assert.match(systemRules(request), /PERSONAL_RULE/)
  assert.equal(lastUser(request), 'PERSONAL_ON', 'rules never expand into a user message')
  request = await ask(other.sessionId, 'OTHER_UNCHANGED')
  assert.doesNotMatch(systemRules(request), /PERSONAL_RULE/)
  assert.equal(local.resourcePreferences().enabled[personalKey], undefined, 'session choices do not change defaults')
  await assert.rejects(call('_monkeyai/session/resources/set', { sessionId: first.sessionId, change: { kind: 'resource', id: 'rule/server/' + teamId, enabled: false } }), 'a required rule has no conversation switch')
  await call('_monkeyai/resources/preferences/set', { enabled: { [optionalKey]: false }, tool_states: {}, builtin_tools: {}, connector_bindings: {} })
  const afterDefault = await create()
  request = await ask(afterDefault.sessionId, 'DEFAULT_SWITCH_OFF')
  assert.doesNotMatch(systemRules(request), /OPTIONAL_TEAM_BODY/, 'the settings switch decides what new conversations start with')
  assert.match(systemRules(request), /TEAM_RULE_V1/, 'the default switch never reaches a required rule')
  assert.match(systemRules(await ask(other.sessionId, 'EXISTING_UNCHANGED')), /OPTIONAL_TEAM_BODY/, 'changing the default leaves existing conversations alone')
  await call('session/close', { sessionId: first.sessionId })
  await call('session/load', { sessionId: first.sessionId, cwd: profile, mcpServers: [] })
  const state = await call<SessionResourceState>('_monkeyai/session/resources', { sessionId: first.sessionId })
  assert.equal(state.preferences.enabled[personalKey], true)
  assert.match(systemRules(await ask(first.sessionId, 'AFTER_REOPEN')), /PERSONAL_RULE/)
  await choose(first.sessionId, false)
  team = 'TEAM_RULE_V2'; version++
  await call('_monkeyai/config/sync', {})
  assert.equal(readFileSync(teamFile, 'utf8'), 'TEAM_RULE_V2')
  request = await ask(first.sessionId, 'LATEST_RULES')
  assert.match(systemRules(request), /TEAM_RULE_V2/)
  assert.doesNotMatch(JSON.stringify(request.messages), /TEAM_RULE_V1|PERSONAL_RULE/, 'disabled and superseded rules are absent from both system prompt and message history')
  rmSync(personalFile)
  const unavailableRule = await choose(first.sessionId, true) as SessionResourceState
  assert.match(unavailableRule.error!, /规则尚未生效/)
  assert.equal(unavailableRule.snapshot!.items.find(item => item.id === personalKey)?.reason, 'resource_unavailable')
  const beforeMissingRule = requests.length
  await assert.rejects(ask(first.sessionId, 'MISSING_SELECTED_RULE'))
  assert.equal(requests.length, beforeMissingRule, 'an unavailable enabled rule cannot be silently ignored')
  await call('_monkeyai/config/sync', {})
  assert.match(systemRules(await ask(first.sessionId, 'RECOVERED_RULE')), /PERSONAL_RULE/)

  holdNextRequest = true
  const running = prompt(first.sessionId, 'RUNNING_RULE_UPDATE')
  void running.catch(() => {})
  await runningRequestReceived
  const beforeUpdate = requests.at(-1)
  assert.match(systemRules(beforeUpdate), /TEAM_RULE_V2/)
  assert.match(systemRules(beforeUpdate), /PERSONAL_RULE/)
  await choose(first.sessionId, false)
  team = 'TEAM_RULE_V3'; version++
  await call('_monkeyai/config/sync', {})
  replyModel(heldResponse!, attachment)
  heldResponse = undefined
  await running
  const continuation = requests.filter(r => lastUser(r) === 'RUNNING_RULE_UPDATE')
  assert.equal(continuation.length, 2, 'updating resources keeps the active turn and its tool continuation')
  assert.ok(continuation[1].messages.some((message: any) => message.role === 'tool'))
  assert.match(systemRules(continuation[1]), /TEAM_RULE_V3/)
  assert.doesNotMatch(systemRules(continuation[1]), /TEAM_RULE_V2|PERSONAL_RULE/, 'the next model request within the same turn uses the latest rule selection')
  const defaultExpert = await create({ profile: 'reviewer' })
  assert.match(systemRules(await ask(defaultExpert.sessionId, 'EXPERT_DEFAULT_RULE')), /PERSONAL_RULE/)
  const expert = await create({ profile: 'reviewer', resourceChanges: [{ kind: 'resource', id: personalKey, enabled: false }] })
  request = await ask(expert.sessionId, 'EXPERT_WITH_PERSONAL_OFF')
  assert.match(JSON.stringify(request.messages), /REVIEWER_PERSONA/)
  assert.doesNotMatch(JSON.stringify(request.messages), /PERSONAL_RULE/, 'expert defaults must not bypass the personal rule choice')
  assert.match(systemRules(request), /TEAM_RULE_V3/)
  team = ''; version++
  await call('_monkeyai/config/sync', {})
  assert.equal(existsSync(teamFile), false, 'removed server rules are removed from the managed Markdown library')
  request = await ask(first.sessionId, 'CLEAR_PREVIOUS_RULES')
  assert.equal(lastUser(request), 'CLEAR_PREVIOUS_RULES')
  assert.doesNotMatch(JSON.stringify(request.messages), /TEAM_RULE_|PERSONAL_RULE/, 'removing rules removes the prompt content instead of appending a revocation message')
  assert.equal(existsSync(join(profile, 'runtime', 'ohmyagent', 'cache', 'rule-contexts')), false, 'native Rules require no message-context cache')
  const history = await call<SessionHistoryPage>('_monkeyai/session/messages', { sessionId: first.sessionId, limit: 100 })
  const users = history.messages.filter(m => m.role === 'user')
  assert.deepEqual(users.at(-1)!.parts, [{ type: 'text', text: 'CLEAR_PREVIOUS_RULES' }])
  assert.deepEqual(users.flatMap(m => m.parts.filter(p => p.type === 'file').map(p => p.name)), ['slash-input.txt'], 'only the user attachment is displayed')
  assert.ok(!JSON.stringify(history).includes('TEAM_RULE_') && !JSON.stringify(history).includes('PERSONAL_RULE'))
  const meta = readFileSync(join(profile, 'runtime', 'sessions', first.sessionId, 'meta.json'), 'utf8')
  assert.equal(JSON.parse(meta).resourcePreferences.enabled[personalKey], false)
  assert.ok(!meta.includes('rules-gateway-secret') && !meta.includes('PERSONAL_RULE'))
  assert.equal(existsSync(join(profile, 'runtime', 'sessions', first.sessionId, 'rule-context')), false)
  await call(acp.methods.agent.session.delete, { sessionId: other.sessionId })
  assert.equal(readFileSync(personalFile, 'utf8'), 'PERSONAL_RULE', 'deleting a conversation does not delete shared rule files')
})
