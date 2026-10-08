import { test } from 'node:test'
import assert from 'node:assert/strict'
import { client, newSession, prompt, scenario } from '../src/harness.ts'
import { WEB_ORIGIN } from '../src/launch.ts'

/** 按时间轮询（Wire.until 只在收到帧时检查，等引擎日志里的请求要按时间等） */
async function eventually(check: () => boolean, what: string, ms = 20_000): Promise<void> {
  const deadline = Date.now() + ms
  while (!check()) {
    if (Date.now() > deadline) throw new Error('timed out waiting for ' + what)
    await new Promise((resolve) => setTimeout(resolve, 20))
  }
}

// 会话还在引擎里恢复（session/create resume 没回）时用户取消：引擎迟一步建好的实例没人用，runtime 要把它销毁，
// 不然它留在引擎里无人跟踪，同一个会话之后也再恢复不了。

test('cancelling while a session is still being resumed destroys the instance the engine finishes late', { timeout: 60_000 }, async (t) => {
  const { rt } = await scenario(t, { env: { FAKE_ENGINE_RESUME_DELAYS_MS: '1500' } })
  const page = await client(rt, { origin: WEB_ORIGIN })
  const sessionId = await newSession(page, rt)
  await prompt(page, sessionId, 'echo:first')
  await page.request('session/close', { sessionId })

  const engineRequests = (method: string) => rt.engineLog().filter((entry) => entry.direction === 'in' && entry.message.method === method).map((entry) => entry.message.params as Record<string, unknown>)
  const resumes = () => engineRequests('session/create').filter((params) => params.resume === sessionId)
  // 关掉之后再发消息：runtime 先恢复会话，假引擎把这次恢复拖 1.5 秒；期间取消
  const pending = page.call('session/prompt', { sessionId, prompt: [{ type: 'text', text: 'echo:second' }] })
  await eventually(() => resumes().length === 1, 'resume request reached the engine')
  page.notify('session/cancel', { sessionId })
  const outcome = await pending
  assert.ok('result' in outcome && (outcome.result as { stopReason: string }).stopReason === 'cancelled', JSON.stringify(outcome))
  assert.equal(engineRequests('session/sendMessage').filter((params) => params.session_id === sessionId).length, 1, 'the cancelled message was not sent')

  // 引擎迟到建好的实例被销毁
  const destroyed = () => engineRequests('session/destroy').concat(engineRequests('session/delete')).filter((params) => params.session_id === sessionId)
  await eventually(() => destroyed().length >= 1, 'the late instance is destroyed')

  // 之后这个会话照常能用：再恢复一次（拖延只有第一次）并发出消息
  const result = await prompt(page, sessionId, 'echo:third')
  assert.equal(result.stopReason, 'end_turn')
  assert.equal(resumes().length, 2, 'the session is resumed again for the next message')
})
