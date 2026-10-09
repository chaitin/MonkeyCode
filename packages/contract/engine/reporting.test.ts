/**
 * [INPUT]: 依赖真实引擎、Go runtime 和开启统计的控制面替身。
 * [OUTPUT]: 验证新建会话、引擎目录、上报 ID 和恢复后的轮次连续性。
 * [POS]: 防止上报接入绕过引擎的会话预分配契约。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { existsSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { jsonFile, MODEL_ID } from '../src/control-plane.ts'
import { liveRuntime, prompt, registerCapability, requireEngine } from './harness.ts'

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
