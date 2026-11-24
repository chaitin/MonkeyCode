/**
 * [INPUT]: 依赖冻结的版本 5 错误会话样本与真实 runtime 的历史接口。
 * [OUTPUT]: 验证旧投影升级到检查点版本 10 后补回报错详情，重开保持一致，原始日志不变。
 * [POS]: 错误详情的跨进程存储兼容契约；不改写冻结样本。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { SessionHistoryPage } from '@monkeyai/protocol'
import { client, scenario } from '../src/harness.ts'
import { launchRuntime } from '../src/launch.ts'

test('a frozen v5 error history recovers the original response without rewriting events', { timeout: 60_000 }, async t => {
  const fixture = JSON.parse(readFileSync(new URL('../vectors/error-history-v5.json', import.meta.url), 'utf8')) as {
    sessionId: string; reason: string; rawError: string; files: Record<string, string>
  }
  const source = mkdtempSync(join(tmpdir(), 'monkeyai-error-v5-'))
  t.after(() => rmSync(source, { recursive: true, force: true }))
  const relative = join('runtime', 'sessions', fixture.sessionId)
  mkdirSync(join(source, relative), { recursive: true })
  for (const [name, text] of Object.entries(fixture.files)) writeFileSync(join(source, relative, name), text)
  const { rt } = await scenario(t, { profileFrom: source, account: false })
  const read = async (runtime: typeof rt) => {
    const page = await (await client(runtime)).request<SessionHistoryPage>('_monkeyai/session/messages', { sessionId: fixture.sessionId, limit: 20 })
    const errors = page.messages.flatMap(message => message.parts.filter(part => part.type === 'error'))
    assert.deepEqual(errors, [{ type: 'error', reason: fixture.reason, rawError: fixture.rawError }])
    assert.equal(page.messages.filter(message => message.role === 'user').length, 1)
  }
  await read(rt)
  await rt.stop()
  assert.equal(readFileSync(join(rt.profileDir, relative, 'events.jsonl'), 'utf8'), fixture.files['events.jsonl'])
  const meta = JSON.parse(readFileSync(join(rt.profileDir, relative, 'meta.json'), 'utf8')) as { schema_version: number }
  assert.equal(meta.schema_version, 12)
  const again = await launchRuntime({ root: rt.root })
  try { await read(again) } finally { await again.dispose() }
})
