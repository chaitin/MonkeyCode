/**
 * [INPUT]: 依赖真实 runtime 进程、引擎替身、会话协议及隔离 profile。
 * [OUTPUT]: 验证退出重启保留项目任务顺序，旧版销毁时间在首次列表读取时恢复。
 * [POS]: 会话活动时间的端到端契约；同时核对用户排序偏好与后续真实活动。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'
import { client, newSession, prompt, scenario } from '../src/harness.ts'
import { launchRuntime } from '../src/launch.ts'

for (const legacy of [false, true]) {
  test(legacy ? 'legacy shutdown timestamps recover before opening project tasks' : 'runtime shutdown preserves project task activity and order', { timeout: 60_000 }, async t => {
    const { rt, cp } = await scenario(t)
    const wire = await client(rt)
    const project = await wire.request<{ id: string }>('_monkeyai/projects/create', { name: 'activity order', cwd: rt.workspace })
    const older = await newSession(wire, rt, { projectId: project.id })
    await prompt(wire, older, 'echo:older activity')
    await delay(5)
    const newer = await newSession(wire, rt, { projectId: project.id })
    await prompt(wire, newer, 'echo:newer activity')

    type Summary = { sessionId: string; updatedAt: string; _meta?: { projectId?: string } }
    const tasks = async (connection: typeof wire) => (await connection.request<{ sessions: Summary[] }>('session/list', {})).sessions
      .filter(session => session._meta?.projectId === project.id)
      .map(({ sessionId, updatedAt }) => ({ sessionId, updatedAt }))
    const before = await tasks(wire)
    const projects = await wire.request('_monkeyai/projects/list', {})
    assert.deepEqual(before.map(session => session.sessionId), [newer, older])
    assert.ok(before[0]!.updatedAt > before[1]!.updatedAt)

    if (legacy) {
      // 固定旧版关闭顺序，使错误时间必然把较旧任务推到前面。
      await wire.request('session/close', { sessionId: newer })
      await delay(5)
      await wire.request('session/close', { sessionId: older })
    }
    assert.equal(await rt.stop(), 0)
    const shutdownTimes: string[] = []
    for (const sessionId of [newer, older]) {
      const directory = join(rt.profileDir, 'runtime', 'sessions', sessionId)
      const metaPath = join(directory, 'meta.json')
      const meta = JSON.parse(readFileSync(metaPath, 'utf8'))
      const events = readFileSync(join(directory, 'events.jsonl'), 'utf8').trim().split('\n').map(line => JSON.parse(line))
      const last = events.at(-1)!
      assert.equal(last.requestMethod, 'session/destroy')
      assert.equal(meta.updatedAt, before.find(session => session.sessionId === sessionId)!.updatedAt)
      shutdownTimes.push(last.at)
      if (legacy) {
        // 只模拟旧版 meta 错误；原始日志、检查点和历史沿用真实运行结果。
        meta.updatedAt = last.at
        writeFileSync(metaPath, JSON.stringify(meta))
      }
    }
    if (legacy) assert.ok(shutdownTimes[1]! > shutdownTimes[0]!)

    const restarted = await launchRuntime({ root: rt.root, serverUrl: cp!.url })
    try {
      const connection = await client(restarted)
      assert.deepEqual(await tasks(connection), before)
      assert.deepEqual(await connection.request('_monkeyai/projects/list', {}), projects)
      await connection.request('session/load', { sessionId: older, cwd: rt.workspace, mcpServers: [] })
      await prompt(connection, older, 'echo:new activity after restart')
      const after = await tasks(connection)
      assert.deepEqual(after.map(session => session.sessionId), [older, newer])
      assert.ok(after[0]!.updatedAt > before[0]!.updatedAt)
    } finally {
      await restarted.dispose()
    }
  })
}
