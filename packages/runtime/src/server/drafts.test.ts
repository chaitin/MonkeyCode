import { test } from 'node:test'
import assert from 'node:assert/strict'
import { EventEmitter } from 'node:events'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import * as acp from '@agentclientprotocol/sdk'
import { MONKEYAI_METHODS as M } from '@monkeyai/protocol/methods'
import type { DraftBook } from '@monkeyai/protocol'
import { Runtime } from '../runtime.ts'
import type { Engine } from '../engines/types.ts'
import { LocalConfig } from '../store/local-config.ts'

// 输入框草稿走运行时：客户端连上读一次，打字时写回，重连后还在。存在 profile 里，不上传。
async function fixture(t: any) {
  const profile = mkdtempSync(join(tmpdir(), 'monkeyai-drafts-api-'))
  const engine = Object.assign(new EventEmitter(), {
    info: { name: 'test', version: '1', protocolVersion: '1', capabilities: [] },
    start: async () => ({ name: 'test', version: '1', protocolVersion: '1', capabilities: [] }),
    stop: async () => {},
    listExperts: async () => [],
  }) as unknown as Engine
  const runtime = new Runtime({ engine, profileDir: profile, local: new LocalConfig(profile, Buffer.alloc(32, 1)) })
  const connection = acp.client({ name: 'test-ui' }).connect(runtime.app)
  t.after(async () => {
    connection.close()
    await runtime.shutdown()
    rmSync(profile, { recursive: true, force: true })
  })
  await connection.agent.request(acp.methods.agent.initialize, { protocolVersion: acp.PROTOCOL_VERSION, clientCapabilities: {} })
  return {
    profile,
    read: () => connection.agent.request<DraftBook>(M.drafts.name, {}),
    write: (target: unknown, draft: unknown) => connection.agent.request(M.draftSet.name, { target, draft }),
  }
}

test('新会话输入框的草稿存得住、读得回、清得掉', async (t) => {
  const f = await fixture(t)
  assert.deepEqual(await f.read(), { sessions: {}, newSessions: {} })
  await f.write({ newSession: 'general' }, { text: '首页打了一半', files: [{ name: 'a.md', uri: 'file:///a.md' }] })
  const book = await f.read()
  assert.equal(book.newSessions.general.text, '首页打了一半')
  assert.deepEqual(book.newSessions.general.files, [{ name: 'a.md', uri: 'file:///a.md' }])
  await f.write({ newSession: 'general' }, null)
  assert.deepEqual(await f.read(), { sessions: {}, newSessions: {} })
})

test('草稿必须挂在真实的会话或新会话上，来路不明的目标直接拒绝', async (t) => {
  const f = await fixture(t)
  await assert.rejects(f.write({ sessionId: 'never-existed' }, { text: 'x', files: [] }), (error: { code?: number }) => error.code === -32002)
  await assert.rejects(f.write({ newSession: '' }, { text: 'x', files: [] }), (error: { code?: number }) => error.code === -32602)
  await assert.rejects(f.write({}, { text: 'x', files: [] }), (error: { code?: number }) => error.code === -32602)
  assert.deepEqual(await f.read(), { sessions: {}, newSessions: {} })
})
