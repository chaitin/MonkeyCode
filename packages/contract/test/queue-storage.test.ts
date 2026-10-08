import { test } from 'node:test'
import assert from 'node:assert/strict'
import { chmodSync, existsSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'
import { client, newSession, prompt, scenario, turnStarted } from '../src/harness.ts'
import { WEB_ORIGIN } from '../src/launch.ts'

// 待发送列表落盘失败时：改动不能报成功，列表里仍引用着的附件也不能被回收。
// 把会话目录改成只读来制造写入失败；Windows 的只读位挡不住当前用户建文件，那里不跑。

interface QueueSnapshot { queue: { messages: { id: string; text: string; attachments: { path: string }[] }[] } }

test('a queue change whose save fails is reported and keeps the attachments the saved list still references', { timeout: 60_000, skip: process.platform === 'win32' ? 'directory permissions do not block the owner on Windows' : false }, async (t) => {
  const { rt } = await scenario(t)
  const page = await client(rt, { origin: WEB_ORIGIN })
  const sessionId = await newSession(page, rt)
  const file = join(rt.root, 'notes.txt')
  writeFileSync(file, 'hello')
  const running = prompt(page, sessionId, 'slow:2500')
  await turnStarted(page, sessionId)
  await page.request('_monkeyai/session/queue', { sessionId, action: 'add', id: 'later', text: 'later', attachments: [{ name: 'notes.txt', uri: pathToFileURL(file).href }] })
  const queued = await page.request<QueueSnapshot>('_monkeyai/session/queue', { sessionId, action: 'get' })
  const stored = queued.queue.messages[0]!.attachments[0]!.path
  assert.ok(existsSync(join(rt.workspace, stored)), 'the attachment was copied into the workspace')

  const sessionDir = join(rt.profileDir, 'runtime', 'sessions', sessionId)
  chmodSync(sessionDir, 0o500)
  // 清理时目录可能已经随临时根目录一起删了
  t.after(() => { try { chmodSync(sessionDir, 0o700) } catch { /* 已删除 */ } })
  const update = await page.call('_monkeyai/session/queue', { sessionId, action: 'update', id: 'later', text: 'changed', keepAttachments: [], attachments: [] })
  chmodSync(sessionDir, 0o700)
  assert.ok('error' in update, 'the failed save is reported instead of returning success')
  assert.ok(existsSync(join(rt.workspace, stored)), 'the attachment the saved list still references is kept')
  const after = await page.request<QueueSnapshot>('_monkeyai/session/queue', { sessionId, action: 'get' })
  assert.equal(after.queue.messages[0]!.text, 'later', 'the saved list is unchanged')
  assert.deepEqual(after.queue.messages[0]!.attachments.map((item) => item.path), [stored])

  // 目录可写之后同样的改动照常生效，旧附件这时才回收
  await page.request('_monkeyai/session/queue', { sessionId, action: 'update', id: 'later', text: 'changed', keepAttachments: [], attachments: [] })
  assert.equal(existsSync(join(rt.workspace, stored)), false, 'a successful save reclaims the dropped attachment')
  await page.request('_monkeyai/session/queue', { sessionId, action: 'remove', id: 'later' })
  await running
})
