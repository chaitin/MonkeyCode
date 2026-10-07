import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readdirSync, readFileSync, statSync } from 'node:fs'
import { join, relative } from 'node:path'
import { expectGolden } from '../src/golden.ts'
import { client, newSession, prompt, scenario } from '../src/harness.ts'
import { launchRuntime } from '../src/launch.ts'

// 磁盘上的会话记录（docs/LOCAL-STORAGE.md）：别的实现要能读旧记录、写出同样的格式。
// 一次对话（含一次放行的工具调用）后正常退出，把会话目录里的三份文件归一化后入金样；
// 在同一个 profile 上重新起 runtime，列表与历史和退出前读到的一样。

function sessionFiles(profileDir: string): Record<string, unknown> {
  const dir = join(profileDir, 'runtime', 'sessions')
  const out: Record<string, unknown> = {}
  for (const name of readdirSync(dir, { recursive: true, encoding: 'utf8' }).sort()) {
    const path = join(dir, name)
    if (!statSync(path).isFile()) continue
    const text = readFileSync(path, 'utf8')
    out[relative(dir, path)] = name.endsWith('.jsonl') ? text.split('\n').filter(Boolean).map((line) => JSON.parse(line)) : name.endsWith('.json') ? JSON.parse(text) : text
  }
  return out
}

test('a finished conversation is stored as meta.json, events.jsonl and replay.jsonl', { timeout: 60_000 }, async (t) => {
  const { rt, cp, n } = await scenario(t)
  const wire = await client(rt)
  wire.handle('session/request_permission', () => ({ outcome: { outcome: 'selected', optionId: 'allow' } }))
  const sessionId = await newSession(wire, rt)
  await wire.request('session/set_mode', { sessionId, modeId: 'default' })
  await prompt(wire, sessionId, 'echo:第一轮 👋')
  await prompt(wire, sessionId, 'tool:Read:文件内容')
  await wire.request('_monkeyai/session/rename', { sessionId, title: '存储金样' })
  // eventSeq 不比：重启后 runtime 可以追加自己的状态事件
  const read = async (connection: typeof wire) => {
    const { eventSeq: _, ...messages } = await connection.request('_monkeyai/session/messages', { sessionId, limit: 20 })
    return { list: await connection.request('session/list', {}), messages }
  }
  const before = n.value(await read(wire))
  assert.equal(await rt.stop(), 0)
  // 字节偏移随临时目录的路径长度变，只核对它们在
  const files = JSON.parse(JSON.stringify(n.value(sessionFiles(rt.profileDir))).replace(/"(events_offset|replay_bytes)":\d+/g, '"$1":"<bytes>"'))
  expectGolden('storage-session', files)

  const again = await launchRuntime({ root: rt.root, serverUrl: cp!.url })
  try {
    assert.deepEqual(n.value(await read(await client(again))), before)
  } finally {
    // 先停它再让第一个 runtime 的清理删目录（after 钩子按登记顺序跑，第一个 runtime 的在前）
    await again.dispose()
  }
})
