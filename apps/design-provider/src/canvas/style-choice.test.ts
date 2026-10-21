/**
 * [INPUT]: 依赖真实风格状态读取、可控会话查询与工具取消信号。
 * [OUTPUT]: 验证风格等待在读取前、读取中及等待期间取消，旧等待不影响下一次选择。
 * [POS]: 画布 MCP 风格选择等待的时序回归。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
import assert from 'node:assert/strict'
import { tmpdir } from 'node:os'
import test from 'node:test'
import { setImmediate } from 'node:timers/promises'
import { DesignSessions, type DesignPayload, type SessionLookup } from '../sessions.ts'
import { DesignCanvasService } from './service.ts'
import { CanvasTools } from './tools.ts'

function deferred() {
  let resolve!: () => void
  const promise = new Promise<void>(done => { resolve = done })
  return { promise, resolve }
}

function styleTools(lookup: SessionLookup) {
  return new CanvasTools({
    service: new DesignCanvasService(new DesignSessions(lookup)),
    session: () => 's', changed: () => {}, juryChanged: () => {},
    capture: async () => { throw new Error('unused') },
  })
}

const waitForStyle = (tools: CanvasTools, signal: AbortSignal) => tools.handle('design_await_style_choice', {}, { headers: {}, signal, progress: async () => {} })
const cancelled = { content: [{ type: 'text', text: 'style_choice_wait_cancelled' }], isError: true }

for (const timing of ['before reading', 'during reading'] as const) {
  for (const decision of [undefined, 'skipped'] as const) {
    test(`style wait cancelled ${timing} stops even when the read returns ${decision ?? 'no decision'}`, async t => {
      const entered = deferred(), release = deferred()
      const tools = styleTools(async () => {
        entered.resolve()
        await release.promise
        return { cwd: tmpdir(), capabilities: { design: { designType: 'prototype', styleDecision: decision } } }
      })
      t.after(() => { release.resolve(); tools.forget('s') })
      const controller = new AbortController()
      if (timing === 'before reading') controller.abort()
      const waiting = waitForStyle(tools, controller.signal)
      if (timing === 'during reading') {
        await entered.promise
        controller.abort()
      }
      release.resolve()
      // 上下文查询已释放，纯 Promise 链应在下一次事件循环前结束，不能重新进入等待。
      assert.deepEqual(await Promise.race([waiting, setImmediate().then(() => 'still waiting')]), cancelled)
    })
  }
}

test('cancelling a registered style waiter leaves the next wait able to receive a choice', async t => {
  const payload: DesignPayload & Record<string, unknown> = { designType: 'prototype' }
  const tools = styleTools(async () => ({ cwd: tmpdir(), capabilities: { design: payload } }))
  t.after(() => tools.forget('s'))
  const controller = new AbortController()
  const first = waitForStyle(tools, controller.signal)
  await setImmediate()
  controller.abort()
  assert.deepEqual(await first, cancelled)

  const next = waitForStyle(tools, new AbortController().signal)
  await setImmediate()
  payload.styleDecision = 'skipped'
  tools.resolveStyleChoice('s')
  const result = await next
  assert.equal(result.isError, undefined)
  assert.deepEqual(result.structuredContent, { designType: 'prototype', decision: 'skipped' })
})
