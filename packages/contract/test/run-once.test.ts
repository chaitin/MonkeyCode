import { test } from 'node:test'
import { expectGolden } from '../src/golden.ts'
import { client, prompt, scenario, transcript } from '../src/harness.ts'
import { MODEL_ID } from '../src/control-plane.ts'

// 一次性会话（docs/RUNTIME-ARCHITECTURE.md 4.5）：session/new 带 _meta.runOnce，只跑一轮；
// 不进列表、不写记录，更新只发给创建它的连接，跑完即删，再发就是不存在的会话。

test('a run-once session answers one prompt to its creator and leaves nothing behind', { timeout: 60_000 }, async (t) => {
  const { rt, n } = await scenario(t)
  const owner = await client(rt, { capability: true })
  const ownerFrom = owner.frames.length
  const other = await client(rt)
  const otherFrom = other.frames.length
  await owner.call('session/new', { cwd: rt.workspace, mcpServers: [], _meta: { runOnce: true } })
  await owner.call('session/new', { cwd: rt.workspace + '/missing', mcpServers: [], _meta: { runOnce: true, model: MODEL_ID } })
  const { sessionId } = await owner.request<{ sessionId: string }>('session/new', { cwd: rt.workspace, mcpServers: [], _meta: { runOnce: true, model: MODEL_ID } })
  await prompt(owner, sessionId, 'echo:只跑一次')
  await owner.call('session/prompt', { sessionId, prompt: [{ type: 'text', text: 'echo:再来一次' }] })
  await other.call('session/list', {})
  expectGolden('run-once', { owner: transcript(owner, n, ownerFrom), other: transcript(other, n, otherFrom) })
})
