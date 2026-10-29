/**
 * [INPUT]: 依赖冻结的旧版 profile、真实 runtime 与协议金样。
 * [OUTPUT]: 验证旧数据的列表、历史和设置兼容，以及销毁时间恢复。
 * [POS]: 存储兼容契约；fixture 保持原字节，金样描述当前读取语义。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { expectGolden } from '../src/golden.ts'
import { client, scenario } from '../src/harness.ts'

// 用户磁盘上已有的数据：fixtures/profile-v1 是 TS 内核在 S3 时写下的 profile（两个会话、一个项目、一份草稿、偏好），
// 工作目录换成了不存在的 /nonexistent/monkeyai-fixture。别的实现接手同一个 profile 时必须读出同样的列表、历史与设置。
// 这份数据代表已经在用户机器上的格式，不要重新生成；格式升级时另加 profile-v2，旧的继续要求能读。

const FIXTURE = fileURLToPath(new URL('../fixtures/profile-v1/', import.meta.url))
const SESSIONS = ['d4d40964-b5b3-434e-80df-859bfe00a2e8', 'd717e504-59b3-4b10-af52-7d60a7788467']

test('a profile written by an earlier runtime reads back the same sessions, projects and drafts', { timeout: 60_000 }, async (t) => {
  const { rt } = await scenario(t, { profileFrom: FIXTURE })
  const wire = await client(rt)
  const read: Record<string, unknown> = {
    list: await wire.request('session/list', {}),
    projects: await wire.request('_monkeyai/projects/list', {}),
    drafts: await wire.request('_monkeyai/drafts', {}),
  }
  for (const sessionId of SESSIONS) {
    read[`messages ${sessionId}`] = await wire.request('_monkeyai/session/messages', { sessionId, limit: 20 })
    read[`outline ${sessionId}`] = await wire.request('_monkeyai/session/outline', { sessionId })
  }
  // 不归一化 id 与时间：updatedAt 应恢复为日志中最后的实际活动，其余固定值保持原样。游标的格式由实现决定。
  const text = JSON.stringify(read).split(rt.root).join('<root>').replace(/"(cursor|olderCursor|newerCursor)":"[^"]*"/g, '"$1":"<cursor>"')
  expectGolden('fixture-profile-v1', JSON.parse(text))

  // 事件日志只追加：读一遍不会改动旧记录
  await rt.stop()
  for (const sessionId of SESSIONS) {
    const path = join('runtime', 'sessions', sessionId, 'events.jsonl')
    assert.equal(readFileSync(join(rt.profileDir, path), 'utf8'), readFileSync(join(FIXTURE, path), 'utf8'), path)
  }
})
