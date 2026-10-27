/**
 * [INPUT]: 依赖真实 runtime、OMA 引擎、本地模型与规则目录替身。
 * [OUTPUT]: 验证规则开关与恢复，以及损坏索引后重启仍能重建正文并发送新会话。
 * [POS]: 规则从账号目录到模型请求的契约回归；文件故障只注入临时 profile。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { readFileSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { ACCESS_TOKEN, REFRESH_TOKEN, jsonFile } from '../src/control-plane.ts'
import { ENGINE_BIN, launchRuntime } from '../src/launch.ts'
import { liveRuntime, newSession, prompt, requireEngine, resourceItems } from './harness.ts'

for (const protocol of ['openai_chat_completions', 'openai_responses'] as const)
for (const expert of ['ordinary', 'local expert', 'server expert']) test(`${protocol}: disabling rules in an existing ${expert} conversation removes them from model requests and survives reopening`, { timeout: 120_000 }, async (t) => {
  if (!requireEngine(t)) return
  const local = { id: 'rule/local/my-rules', marker: 'LOCAL_RULE_MARKER' }
  const rules = [
    { id: '11111111-1111-4111-8111-111111111111', name: 'Team rule', content: 'TEAM_RULE_MARKER', ownership_type: 'system', required: false, revision: 1 },
    { id: '22222222-2222-4222-8222-222222222222', name: 'Personal rule', content: 'PERSONAL_RULE_MARKER', ownership_type: 'user', user: { id: 'owner', name: 'Owner' }, required: false, revision: 1 },
  ].map(rule => ({ ...rule, sha256: createHash('sha256').update(rule.content).digest('hex') }))
  const choices = [local, ...rules.map(rule => ({ id: 'rule/server/' + rule.id, marker: rule.content }))]
  const expertId = expert === 'server expert' ? '33333333-3333-4333-8333-333333333333' : 'reviewer'
  const manifestPath = `/api/v1/experts/${expertId}/manifest`
  const historicalReply = `I followed ${local.marker} and will keep using that response style.`
  const live = await liveRuntime(t, { protocol, turn: (_request, step) => step === 1 ? historicalReply : 'Done.', resources: { rules, ...(expert === 'server expert' ? {
    experts: [{ id: expertId, name: 'Reviewer', description: 'Review', version: 'v1', manifest_path: manifestPath, available: true, issues: [], ownership_type: 'system' }],
    files: { [manifestPath]: jsonFile({ expert_id: expertId, name: 'Reviewer', prompt: 'EXPERT_PROMPT_MARKER', version: 'v1', available: true, rules, skills: [], connectors: [], issues: [] }) },
  } : {}) } })
  await live.page.request('_monkeyai/config/rules/set', { content: local.marker })
  if (expert === 'local expert') await live.page.request('_monkeyai/config/experts/set', { experts: [{ id: expertId, name: 'Reviewer', description: 'Review', prompt: 'EXPERT_PROMPT_MARKER', default_model: '', builtin_tools: {}, skill_ids: [], rule_ids: ['local/my-rules', ...rules.map(rule => rule.id)], connectors: [] }] })
  const { sessionId } = await newSession(live.page, live.rt, { ...(expert !== 'ordinary' ? { profile: expertId } : {}), resourceChanges: choices.map(({ id }) => ({ kind: 'resource', id, enabled: true })) })
  const enabledIds = new Set(choices.map(rule => rule.id))

  const checkPrompt = async () => {
    const before = live.model.requests.length
    assert.equal((await prompt(live.page, sessionId, 'Say done.')).stopReason, 'end_turn')
    const requests = live.model.requests.slice(before)
    assert.ok(requests.length > 0, 'the prompt reached the model')
    for (const request of requests) {
      const instructions = JSON.stringify(request.messages.filter(message => message.role === 'system' || message.role === 'developer'))
      for (const rule of choices) assert.equal(instructions.includes(rule.marker), enabledIds.has(rule.id), `the model receives ${rule.id} as an instruction only while enabled`)
      if (expert !== 'ordinary') assert.match(instructions, /EXPERT_PROMPT_MARKER/)
      if (before > 0) assert.ok(request.messages.some(message => message.role === 'assistant' && JSON.stringify(message.content).includes(historicalReply)), 'changing rule selection preserves prior replies')
    }
  }
  const toggle = async (id: string, enabled: boolean) => {
    const state = await live.page.request<{ preferences: { enabled: Record<string, boolean> } }>('_monkeyai/session/resources/set', { sessionId, change: { kind: 'resource', id, enabled } })
    assert.equal(state.preferences.enabled[id], enabled, 'the conversation saves its rule choice')
    const rule = (await resourceItems(live.page, sessionId)).find(item => item.id === id)
    assert.equal(rule?.enabled, enabled, 'the engine applies the rule choice')
    if (enabled) enabledIds.add(id)
    else enabledIds.delete(id)
  }

  await checkPrompt()
  for (const { id } of choices) {
    await toggle(id, false)
    await checkPrompt()
  }
  await live.page.request('session/close', { sessionId })
  await live.page.request('session/load', { sessionId, cwd: live.rt.workspace, mcpServers: [] })
  await checkPrompt()
  for (const { id } of choices) {
    await toggle(id, true)
    await checkPrompt()
  }
  // 已有对话可能尚未在引擎里恢复：先保存关闭选择，下一次发送再应用。
  await live.page.request('session/close', { sessionId })
  for (const { id } of choices) {
    const state = await live.page.request<{ preferences: { enabled: Record<string, boolean> } }>('_monkeyai/session/resources/set', { sessionId, change: { kind: 'resource', id, enabled: false } })
    assert.equal(state.preferences.enabled[id], false)
    enabledIds.delete(id)
  }
  await checkPrompt()
  assert.deepEqual(live.model.errors, [])
})

for (const damaged of [{ name: 'empty', content: '' }, { name: 'truncated', content: '[' }])
test(`a corrupt rule index (${damaged.name}) is rebuilt after restart and new conversations receive all required rules`, { timeout: 120_000 }, async (t) => {
  if (!requireEngine(t)) return
  const rules = [
    { id: '11111111-1111-4111-8111-111111111111', name: '沉淀技能 i-have-a-routine 触发器', content: 'REQUIRED_ROUTINE_RULE' },
    { id: '22222222-2222-4222-8222-222222222222', name: '冷知识', content: 'REQUIRED_KNOWLEDGE_RULE' },
  ].map(rule => ({ ...rule, ownership_type: 'system', required: true, revision: 1, sha256: createHash('sha256').update(rule.content).digest('hex') }))
  const live = await liveRuntime(t, { turn: () => 'Done.', resources: { rules } })
  await live.rt.stop()
  const directory = join(live.rt.profileDir, 'runtime', 'ohmyagent', 'rules')
  const indexPath = join(directory, '.monkeyai-managed.json')
  writeFileSync(indexPath, damaged.content)
  rmSync(join(directory, 'team', rules[0]!.id + '.md'))
  writeFileSync(join(directory, 'team', rules[1]!.id + '.md'), 'OUTDATED_KNOWLEDGE_RULE')
  const manualPath = join(directory, 'team', 'manual.md')
  writeFileSync(manualPath, 'KEEP_MANUAL_RULE')

  const restarted = await launchRuntime({
    root: live.rt.root,
    engineBin: ENGINE_BIN,
    serverUrl: live.cp.url,
    credentials: { server: live.cp.url, tokens: { accessToken: ACCESS_TOKEN, refreshToken: REFRESH_TOKEN, expiresAt: new Date(Date.now() + 3600_000).toISOString() } },
  })
  try {
    const page = await restarted.connect({ timeoutMs: 60_000 })
    await page.request('initialize', { protocolVersion: 1, clientCapabilities: {} })
    await page.request('_monkeyai/config/sync', {})
    const { sessionId } = await newSession(page, restarted)
    assert.equal((await prompt(page, sessionId, 'Say done.')).stopReason, 'end_turn')
    const requests = live.model.requests
    assert.ok(requests.length > 0, 'the new conversation reached the model after restart')
    for (const request of requests) {
      const instructions = JSON.stringify(request.messages.filter(message => message.role === 'system' || message.role === 'developer'))
      for (const rule of rules) assert.ok(instructions.includes(rule.content), 'every required rule remains enforced')
      assert.ok(!instructions.includes('OUTDATED_KNOWLEDGE_RULE'), 'stale rule text was replaced')
    }
    const items = await resourceItems(page, sessionId)
    for (const rule of rules) {
      const item = items.find(item => item.id === 'rule/server/' + rule.id)
      assert.ok(item?.enabled && item.available, 'the engine loaded the required rule')
      assert.equal(readFileSync(join(directory, 'team', rule.id + '.md'), 'utf8'), rule.content)
    }
    assert.deepEqual(JSON.parse(readFileSync(indexPath, 'utf8')), rules.map(rule => 'team/' + rule.id + '.md'))
    assert.equal(readFileSync(manualPath, 'utf8'), 'KEEP_MANUAL_RULE')
    assert.deepEqual(live.model.errors, [])
  } finally {
    await restarted.dispose()
  }
})
