/**
 * [INPUT]: 依赖原生资源恢复策略与可控对话框动作。
 * [OUTPUT]: 验证重载、再次唤起、并发提示及失败后的再次恢复。
 * [POS]: 白屏恢复策略回归；不依赖渲染进程或系统对话框。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { createWebPayloadRecovery } from '../src/main/web-payload.ts'

function fixture(prompt = async () => 'retry') {
  const calls = []
  const recovery = createWebPayloadRecovery({
    prompt: async () => { calls.push('prompt'); return prompt() },
    reload: () => calls.push('reload'), update: () => calls.push('update'), quit: () => calls.push('quit'),
  })
  return { recovery, calls }
}

test('原生重试重新加载；再次失败仍能重新提示', async () => {
  const { recovery, calls } = fixture()
  assert.equal(recovery.retry(), false)
  await recovery.report()
  assert.deepEqual(calls, ['prompt', 'reload'])
  assert.equal(recovery.retry(), false)
  await recovery.report()
  assert.deepEqual(calls, ['prompt', 'reload', 'prompt', 'reload'])
})

test('检查更新后仍白屏，再次唤起触发一次重载', async () => {
  const { recovery, calls } = fixture(async () => 'update')
  await recovery.report()
  assert.deepEqual(calls, ['prompt', 'update'])
  assert.equal(recovery.retry(), true)
  assert.equal(recovery.retry(), false)
  assert.deepEqual(calls, ['prompt', 'update', 'reload'])
})

test('同一轮加载的资源稍后失败不重复弹窗，新一轮失败仍能提示', async () => {
  const { recovery, calls } = fixture(async () => 'update')
  await recovery.report()
  await recovery.report()
  assert.deepEqual(calls, ['prompt', 'update'])
  recovery.loading()
  await recovery.report()
  assert.deepEqual(calls, ['prompt', 'update', 'prompt', 'update'])
})

test('多个资源同时失败只显示一个对话框，提示期间唤起不重载', async () => {
  const dialog = Promise.withResolvers()
  const { recovery, calls } = fixture(() => dialog.promise)
  const first = recovery.report()
  await recovery.report()
  assert.equal(recovery.retry(), false)
  assert.deepEqual(calls, ['prompt'])
  dialog.resolve('retry')
  await first
  assert.deepEqual(calls, ['prompt', 'reload'])
})

test('用户手动导航后清除失败状态，正常唤起不跳回首页', async () => {
  const { recovery, calls } = fixture(async () => 'update')
  await recovery.report()
  recovery.loading()
  assert.equal(recovery.retry(), false)
  assert.deepEqual(calls, ['prompt', 'update'])
})

test('原生对话框失败后释放提示状态，下次唤起仍可重试', async () => {
  const { recovery, calls } = fixture(async () => { throw new Error('dialog failed') })
  await assert.rejects(recovery.report(), /dialog failed/)
  assert.equal(recovery.retry(), true)
  assert.deepEqual(calls, ['prompt', 'reload'])
})

test('退出动作交给宿主退出流程', async () => {
  const { recovery, calls } = fixture(async () => 'quit')
  await recovery.report()
  assert.deepEqual(calls, ['prompt', 'quit'])
})
