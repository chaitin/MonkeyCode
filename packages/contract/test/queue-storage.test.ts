/**
 * [INPUT]: 依赖真实 runtime、引擎记录与可控文件系统权限。
 * [OUTPUT]: 验证队列写入失败的错误、附件保留及发送占位保护。
 * [POS]: 队列持久化的故障回归；仅在权限能阻止写入的平台执行。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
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

// 会话目录不可写时，排队的消息不能被发出去：发送占位存不上就不发（不然出队也存不上，同一条会在队首被反复取出来发，
// 重复执行工具、重复扣额度）；队列在内存里停住、界面显示已暂停，磁盘恢复后用户点继续，这条恰好发一次
test('a queue whose placeholder cannot be saved stops instead of sending the same message again and again', { timeout: 60_000, skip: process.platform === 'win32' ? 'directory permissions do not block the owner on Windows' : false }, async (t) => {
  const { rt } = await scenario(t)
  const page = await client(rt, { origin: WEB_ORIGIN })
  const sessionId = await newSession(page, rt)
  const sent = () => rt.engineLog().filter((entry) => entry.direction === 'in' && entry.message.method === 'session/sendMessage' && (entry.message.params as { message?: string }).message === 'echo:排队的那条').length
  const running = prompt(page, sessionId, 'slow:800')
  await turnStarted(page, sessionId)
  await page.request('_monkeyai/session/queue', { sessionId, action: 'add', id: 'queued', text: 'echo:排队的那条' })

  const sessionDir = join(rt.profileDir, 'runtime', 'sessions', sessionId)
  chmodSync(sessionDir, 0o500)
  t.after(() => { try { chmodSync(sessionDir, 0o700) } catch { /* 已删除 */ } })
  await running
  // 这一轮结束后运行时会去发排队的那条；给它足够的时间暴露反复发送
  await new Promise((resolve) => setTimeout(resolve, 1500))
  assert.equal(sent(), 0, 'nothing is sent while its placeholder cannot be saved')
  const held = await page.request<{ queue: { paused: boolean; messages: { id: string }[] } }>('_monkeyai/session/queue', { sessionId, action: 'get' })
  assert.deepEqual(held.queue.messages.map((item) => item.id), ['queued'], 'the message is still waiting')
  assert.equal(held.queue.paused, true, 'the queue shows as paused even though the pause could not be saved')

  chmodSync(sessionDir, 0o700)
  await page.request('_monkeyai/session/queue', { sessionId, action: 'resume' })
  const deadline = Date.now() + 20_000
  while (sent() === 0 && Date.now() < deadline) await new Promise((resolve) => setTimeout(resolve, 20))
  await new Promise((resolve) => setTimeout(resolve, 500))
  assert.equal(sent(), 1, 'after the user resumes it is sent exactly once')
})
