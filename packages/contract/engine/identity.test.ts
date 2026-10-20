/**
 * [INPUT]: 依赖真实 Runtime/引擎、可变公开品牌接口及本机模型请求记录。
 * [OUTPUT]: 验证品牌从服务端到模型的改名、恢复、单轮与失败保留，无凭据或额外字段泄露。
 * [POS]: 跨进程身份传递契约；不使用真实外部模型。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { jsonFile } from '../src/control-plane.ts'
import { liveRuntime, newSession, prompt, requireEngine } from './harness.ts'

for (const protocol of ['openai_chat_completions', 'openai_responses'] as const) {
  test(`${protocol}: server branding reaches real model requests across rename, resume and run-once`, { timeout: 120_000 }, async t => {
    if (!requireEngine(t)) return
    const path = '/api/auth/v1/branding'
    const unexpected = 'EXTRA_SERVER_FIELD_MUST_NOT_REACH_MODEL'
    const live = await liveRuntime(t, { protocol, turn: () => 'Historical reply naming the old product.', resources: {
      files: { [path]: jsonFile({ product_name: ' 团队助手 ', workspace_name: ' 研发团队 ', prompt: unexpected, api_key: unexpected }) },
    } })
    const created = await newSession(live.page, live.rt)
    const check = async (sessionId: string, name: string, team: string) => {
      const before = live.model.requests.length
      assert.equal((await prompt(live.page, sessionId, 'Who are you?')).stopReason, 'end_turn')
      const requests = live.model.requests.slice(before)
      assert.ok(requests.length > 0, 'input reached the model')
      for (const request of requests) {
        const instructions = request.messages.filter(message => message.role === 'system' || message.role === 'developer')
          .map(message => typeof message.content === 'string' ? message.content : JSON.stringify(message.content)).join('\n')
        assert.ok(instructions.includes(JSON.stringify({ product_name: name, team_name: team })), 'current server labels are model-visible instructions')
        assert.ok(!instructions.includes('"workspace_name"'), 'wire field name does not reach the model')
        assert.equal(instructions.split('# Product identity').length, 2, 'exactly one current identity block')
        assert.ok(!instructions.includes(unexpected), 'only the two public label fields cross the boundary')
      }
    }
    await check(created.sessionId, '团队助手', '研发团队')
    // No model-catalog version change or manual sync: the next input refreshes branding.
    live.cp.resources.files[path] = jsonFile({ product_name: '新名字', workspace_name: '' })
    await check(created.sessionId, '新名字', '')
    await live.page.request('session/close', { sessionId: created.sessionId })
    live.cp.resources.files[path] = jsonFile({ product_name: '恢复后的名字', workspace_name: '新团队' })
    await check(created.sessionId, '恢复后的名字', '新团队')
    const once = await newSession(live.page, live.rt, { runOnce: true })
    await check(once.sessionId, '恢复后的名字', '新团队')
    live.cp.resources.files[path] = jsonFile({ product_name: null, workspace_name: 'invalid' })
    await check(created.sessionId, '恢复后的名字', '新团队')
    const publicRequests = live.cp.requests.filter(request => request.path === path)
    assert.ok(publicRequests.length >= 5)
    assert.ok(publicRequests.every(request => request.method === 'GET' && request.authorization === null), 'branding never receives OAuth credentials')
    assert.deepEqual(live.model.errors, [])
  })
}
