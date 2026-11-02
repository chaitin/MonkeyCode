/**
 * [INPUT]: 依赖真实 runtime、引擎和模型请求探针。
 * [OUTPUT]: 验证两种模型协议中客户端语言从请求元数据进入模型，支持切换、恢复和无设置自动判断。
 * [POS]: 回复语言的端到端契约；模型替身仅验证指令传递，不评估真实模型翻译质量。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { liveRuntime, newSession, requireEngine } from './harness.ts'

for (const protocol of ['openai_chat_completions', 'openai_responses'] as const) {
  test(`client response language reaches the real model via ${protocol}`, { timeout: 120_000 }, async t => {
    if (!requireEngine(t)) return
    const live = await liveRuntime(t, { protocol, turn: () => 'Done.' })
    const created = await newSession(live.page, live.rt)
    const check = async (language?: string) => {
      const before = live.model.requests.length
      const result = await live.page.request<{ stopReason: string }>('session/prompt', {
        sessionId: created.sessionId,
        prompt: [{ type: 'text', text: language === 'en-US' ? '请介绍你的能力。' : 'Describe your capabilities.' }],
        ...(language ? { _meta: { clientLanguage: language } } : {}),
      })
      assert.equal(result.stopReason, 'end_turn')
      const requests = live.model.requests.slice(before)
      assert.ok(requests.length > 0)
      for (const request of requests) {
        const instructions = request.messages.filter(message => message.role === 'system' || message.role === 'developer')
          .map(message => typeof message.content === 'string' ? message.content : JSON.stringify(message.content)).join('\n')
        if (language) {
          assert.ok(instructions.includes(`language tag "${language}"`))
          assert.ok(instructions.includes('takes precedence over automatic language detection'))
        } else {
          assert.ok(!instructions.includes('# Client response language'))
          assert.ok(instructions.includes("Use the same language as the user's message"))
        }
      }
    }
    await check()
    await check('zh-CN')
    await check('en-US')
    await live.page.request('session/close', { sessionId: created.sessionId })
    await live.page.request('session/load', { sessionId: created.sessionId, cwd: live.rt.workspace, mcpServers: [], _meta: { clientLanguage: 'zh-CN' } })
    await check('zh-CN')
    assert.deepEqual(live.model.errors, [])
  })
}
