/**
 * [INPUT]: 依赖本地模型替身与显式分块的 HTTP 请求。
 * [OUTPUT]: 验证两个模型协议的中文提示词跨 UTF-8 字节分块后仍逐字保持原文。
 * [POS]: 模型接收探针的独立回归，不依赖真实引擎。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { request } from 'node:http'
import { setImmediate } from 'node:timers/promises'
import { startModel } from './harness.ts'

for (const protocol of ['openai_chat_completions', 'openai_responses'] as const) {
  test(`${protocol}: model stub preserves Chinese split inside a UTF-8 character`, async t => {
    const model = await startModel(() => 'Done.', protocol)
    t.after(() => model.close())
    const messages = [{ role: 'system', content: '中文专家提示词：𠮷，保持原文。' }]
    const body = Buffer.from(JSON.stringify({
      model: 'test', stream: true,
      tools: protocol === 'openai_responses' ? [{ name: 'Bash' }] : [{ function: { name: 'Bash' } }],
      ...(protocol === 'openai_responses' ? { input: messages } : { messages }),
    }))
    const split = body.indexOf(Buffer.from('中')) + 1
    let outgoing!: ReturnType<typeof request>
    const result = new Promise<number | undefined>((resolve, reject) => {
      outgoing = request(model.url + (protocol === 'openai_responses' ? '/responses' : '/chat/completions'), { method: 'POST' }, response => {
        response.resume()
        response.on('end', () => resolve(response.statusCode))
        response.on('error', reject)
      })
      outgoing.on('error', reject)
    })
    outgoing.write(body.subarray(0, split))
    await setImmediate()
    outgoing.end(body.subarray(split))
    assert.equal(await result, 200)
    assert.deepEqual(model.errors, [])
    assert.deepEqual(model.requests[0]?.messages, messages)
  })
}
