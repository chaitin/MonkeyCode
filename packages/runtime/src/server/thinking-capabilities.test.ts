import { test } from 'node:test'
import assert from 'node:assert/strict'
import { existsSync, mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import * as acp from '@agentclientprotocol/sdk'
import { thinkingCapabilities, thinkingPreference } from '@monkeyai/protocol/thinking'
import { validateThinking } from '../models.ts'
import { Runtime } from '../runtime.ts'
import { LocalConfig } from '../store/local-config.ts'
import { ConfigSync } from '../sync/config-sync.ts'
import { AgentApi } from './api.ts'
import { OhmyagentEngine } from '../engines/ohmyagent/engine.ts'

const levels = ['minimal', 'low', 'medium', 'high', 'xhigh']
test('thinking capabilities follow wire identity, protocol overrides and engine control modes', () => {
  assert.deepEqual(thinkingCapabilities('anthropic', 'team/deepseek-v4-flash').efforts, levels)
  assert.deepEqual(thinkingCapabilities('anthropic', 'DeepSeek-v4-pro').efforts, levels)
  assert.deepEqual(thinkingCapabilities('anthropic', 'opaque-model', 'https://api.deepseek.com/v1').efforts, levels)
  assert.deepEqual(thinkingCapabilities('anthropic', 'claude-sonnet-4-20250514').efforts, ['low', 'medium', 'high', 'max'])
  assert.deepEqual(thinkingCapabilities('anthropic', 'kimi-k2.6').efforts, ['low', 'medium', 'high', 'xhigh', 'max'])
  assert.deepEqual(thinkingCapabilities('openai_chat_completions', 'kimi-k2.5'), { canDisable: true, efforts: [] })
  assert.deepEqual(thinkingPreference(null, thinkingCapabilities('openai_chat_completions', 'kimi-k2.5')), { enabled: true })
  assert.deepEqual(thinkingPreference({ enabled: false }, thinkingCapabilities('anthropic', 'kimi-k2.6')), { enabled: true, effort: 'low' })
  assert.deepEqual(thinkingPreference(null, thinkingCapabilities('anthropic', 'kimi-k3')), { enabled: true, effort: 'low' })
  assert.deepEqual(validateThinking('anthropic', { enabled: true, effort: 'xhigh' }, 'deepseek-v4-flash'), { enabled: true, effort: 'xhigh' })
  assert.throws(() => validateThinking('anthropic', { enabled: true, effort: 'max' }, 'deepseek-v4-flash'), /supported: minimal, low, medium, high, xhigh/)
})

test('the real engine accepts and restores DeepSeek xhigh through the Anthropic interface', { timeout: 20000 }, async t => {
  const platform = ({ darwin: 'mac', win32: 'win', linux: 'linux' } as Record<string, string>)[process.platform]
  const binary = fileURLToPath(new URL(`../../../../apps/desktop/resources/bin/${platform}-${process.arch}/ohmyagent${process.platform === 'win32' ? '.exe' : ''}`, import.meta.url))
  if (!existsSync(binary)) { t.skip('Bundled engine unavailable'); return }
  const profile = mkdtempSync(join(tmpdir(), 'monkeyai-model-thinking-'))
  t.mock.method(globalThis, 'fetch', async () => Response.json({ version: '1', model_gateway: { base_url: 'https://gateway.invalid/v1', authentication: 'api_key' }, models: [{
    id: 'deepseek', model: 'deepseek-v4-flash', display_name: 'Team model', protocol: 'anthropic', ownership_type: 'system', user: { id: 'owner', name: 'Owner' }, context_window_tokens: 32000, max_output_tokens: 1000, supports_vision: false, credit_multiplier: 1,
  }] }))
  const config = new ConfigSync({ api: new AgentApi('https://server.invalid', async () => 'access-token'), userId: 'owner', deviceName: 'fixture', keys: { get: () => ({ id: 'key', api_key: 'fixture-key', key_prefix: 'fixture', scopes: [], expires_at: null }), set: async () => {} } })
  await config.refresh()
  const local = new LocalConfig(profile, Buffer.alloc(32)), engine = new OhmyagentEngine({ bin: binary, profileDir: profile })
  const runtime = new Runtime({ profileDir: profile, engine, local, configSync: config })
  const connection = acp.client({ name: 'thinking-test' }).connect(runtime.app)
  t.after(async () => { connection.close(); await runtime.shutdown(); rmSync(profile, { recursive: true, force: true }) })
  const call = <T,>(method: string, params: unknown) => connection.agent.request<T>(method, params)
  const create = () => call<{ sessionId: string; _meta: { thinking: unknown } }>('session/new', { cwd: profile, mcpServers: [], _meta: { model: 'deepseek' } })
  const first = await create()
  const thinking = { enabled: true, effort: 'xhigh' }
  assert.deepEqual(await call('_monkeyai/session/thinking/set', { sessionId: first.sessionId, thinking }), { thinking })
  await call('_monkeyai/preferences/model-thinking/set', { model: 'deepseek', thinking })
  assert.deepEqual(local.modelThinking().deepseek, thinking)
  assert.deepEqual((await create())._meta.thinking, thinking)
  await assert.rejects(call('_monkeyai/session/thinking/set', { sessionId: first.sessionId, thinking: { enabled: true, effort: 'max' } }))
  assert.deepEqual(await call('_monkeyai/session/thinking/set', { sessionId: first.sessionId, thinking: { enabled: true, effort: 'minimal' } }), { thinking: { enabled: true, effort: 'minimal' } })
})
