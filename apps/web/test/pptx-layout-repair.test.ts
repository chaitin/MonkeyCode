import test from 'node:test'
import assert from 'node:assert/strict'
import { fileURLToPath } from 'node:url'
import type { SlideDeckValidation } from '@monkeyai/host-bridge'
import { repairSlideLayout } from '../src/features/design-canvas/pptx-layout-repair.ts'
import { createSourceLoader } from './helpers/load-source.ts'

const report = (status: SlideDeckValidation['status'], digest = 'initial'): SlideDeckValidation => ({ version: 1, status, outputDigest: digest, checkedSlides: 11, totalSlides: 11, reportPath: '.monkeyai/design/s/validation/report.html', issues: status === 'passed' ? [] : [{ slide: 11, severity: 'warning', code: 'layout', message: '文字越界' }] })

for (const status of ['passed', 'unavailable'] as const) test(`排版${status}时不发送无依据修复`, async () => {
  const messages: string[] = []
  await repairSlideLayout({ validate: async () => report(status), repairBatch: async () => assert.fail('不应修改'), onStatus: value => messages.push(value), signal: new AbortController().signal })
  assert.match(messages.at(-1)!, status === 'passed' ? /通过/ : /检查未完成/)
})

test('先完成全部页面修改再统一复检，通过后停止', async () => {
  const events: string[] = [], messages: string[] = []
  let validations = 0
  const result = await repairSlideLayout({
    validate: async () => { events.push('validate'); return ++validations === 1 ? report('warning') : report('passed', 'fixed') },
    repairBatch: async prompt => { events.push('repair'); assert.match(prompt, /第 1\/3 轮/); assert.match(prompt, /canvas_commit_html/); assert.match(prompt, /report.html/); assert.match(prompt, /不打开报告/); assert.match(prompt, /不要自行导出/) },
    onStatus: value => messages.push(value), signal: new AbortController().signal,
  })
  assert.deepEqual(events, ['validate', 'repair', 'validate'])
  assert.equal(messages.at(-1), '排版校对完成，检查通过')
  assert.equal(result.status, 'passed')
  assert.equal(result.outputDigest, 'fixed', '向下载交接最终复检的文件版本')
})

test('最多三个整稿修复批次，不会执行第四轮', async () => {
  let validations = 0, batches = 0
  const messages: string[] = []
  const result = await repairSlideLayout({ validate: async () => report('failed', String(++validations)), repairBatch: async () => { batches++ }, onStatus: value => messages.push(value), signal: new AbortController().signal })
  assert.equal(batches, 3)
  assert.equal(validations, 4)
  assert.match(messages.at(-1)!, /第 11 页仍需处理/)
  assert.equal(result.outputDigest, '4')
  assert.equal(result.status, 'failed', '校对结束不能冒充检查通过')
})

test('没有实际修改时停止，不能拿同一份报告空转三轮', async () => {
  let batches = 0
  const messages: string[] = []
  await repairSlideLayout({ validate: async () => report('warning'), repairBatch: async () => { batches++ }, onStatus: value => messages.push(value), signal: new AbortController().signal })
  assert.equal(batches, 1)
  assert.match(messages.at(-1)!, /未产生有效排版修改/)
})

test('取消或修复请求失败后不再重导出', async () => {
  for (const cancel of [true, false]) {
    const controller = new AbortController()
    let validations = 0
    await assert.rejects(repairSlideLayout({ validate: async () => { validations++; return report('failed') }, repairBatch: async () => { if (cancel) controller.abort(); else throw new Error('请求失败') }, onStatus: () => {}, signal: controller.signal }))
    assert.equal(validations, 1)
  }
})

function sessionFixture() {
  const listeners = new Set<() => void>()
  const requests: any[] = []
  const view: any = { status: 'idle', sending: false, ask: null, question: null, messages: [], queue: { messages: [], paused: false } }
  const state: any = { ready: true, views: { s: view }, queue: async (request: any) => { requests.push(request) } }
  const { sendPptxRepairBatch } = createSourceLoader({ './store': { useSessions: { getState: () => state, subscribe: (listener: () => void) => { listeners.add(listener); return () => listeners.delete(listener) } } } }).load(fileURLToPath(new URL('../src/features/sessions/pptx-layout-repair.ts', import.meta.url)))
  return { sendPptxRepairBatch, state, view, requests, listeners, update: () => { for (const listener of listeners) listener() } }
}

test('入队确认不等于完成，必须等对应 queueMessageId 的执行结束', async () => {
  const f = sessionFixture()
  let done = false
  const running = f.sendPptxRepairBatch('s', '修复全部问题页', new AbortController().signal).then(() => { done = true })
  await Promise.resolve()
  assert.equal(f.requests.length, 1)
  assert.equal(f.requests[0].sendIfIdle, true)
  f.view.messages = [{ role: 'user', queueMessageId: 'unrelated' }]
  f.update()
  await Promise.resolve()
  assert.equal(done, false)
  f.view.messages.push({ role: 'user', queueMessageId: f.requests[0].id })
  f.update()
  await Promise.resolve()
  assert.equal(done, false, '用户消息先到，不能误认旧 idle 状态为修复结束')
  f.view.status = 'running'
  f.update()
  await Promise.resolve()
  assert.equal(done, false)
  f.view.status = 'idle'
  f.update()
  await running
  assert.equal(done, true)
  assert.equal(f.listeners.size, 0)
})

for (const status of ['idle', 'interrupted', 'error'] as const) test(`${status} 且空队列暂停时可启动独立修复，不恢复旧队列`, async () => {
  const f = sessionFixture()
  f.view.status = status
  f.view.queue.paused = true
  // 与 runtime 相同：主动发送只提交新消息，不清除队列的暂停标记。
  f.state.queue = async (request: any) => {
    f.requests.push(request)
    f.view.queue.messages = [{ id: request.id }]
    f.view.queue.submittingId = request.id
    f.update()
  }
  let done = false
  const running = f.sendPptxRepairBatch('s', '修复', new AbortController().signal).then(() => { done = true })
  await Promise.resolve()
  assert.equal(f.requests.length, 1)
  assert.equal(f.requests[0].action, 'add')
  assert.equal(f.requests[0].sendIfIdle, true)
  assert.equal(done, false)
  assert.equal(f.listeners.size, 1, '暂停旧队列不能误报正在提交的新修复失败')
  f.view.status = 'running'
  f.view.messages.push({ role: 'user', queueMessageId: f.requests[0].id })
  f.view.queue.submittingId = undefined
  f.update()
  assert.equal(f.listeners.size, 1, '正在执行时不能被迟到的暂停队列快照误判为失败')
  f.view.queue.messages = []
  f.view.status = 'idle'
  f.update()
  await running
  assert.equal(done, true)
  assert.equal(f.view.queue.paused, true)
  assert.equal(f.listeners.size, 0)
})

for (const [reason, expected] of [
  ['disconnect', /会话连接已断开/], ['missing', /会话尚未加载完成/],
  ['ask', /等待你授权/], ['question', /等待你回答/], ['running', /AI 正在处理当前任务/],
  ['sending', /消息正在发送/], ['submitting', /消息正在发送/],
  ['dispatching', /发送结果尚未确认/], ['queued', /还有待发送消息/], ['paused', /队列已暂停/],
] as const) test(`修复被 ${reason} 阻塞时给出具体原因，不入队`, async () => {
  const f = sessionFixture()
  if (reason === 'disconnect') f.state.ready = false
  if (reason === 'missing') delete f.state.views.s
  if (reason === 'ask') f.view.ask = {}
  if (reason === 'question') f.view.question = {}
  if (reason === 'running') f.view.status = 'running'
  if (reason === 'sending') f.view.sending = true
  if (reason === 'submitting') f.view.queue.submittingId = 'old'
  if (reason === 'dispatching') f.view.queue.dispatchingId = 'old'
  if (reason === 'queued' || reason === 'paused') f.view.queue.messages = [{ id: 'old' }]
  if (reason === 'paused') f.view.queue.paused = true
  await assert.rejects(f.sendPptxRepairBatch('s', '修复', new AbortController().signal), expected)
  assert.equal(f.requests.length, 0)
  assert.equal(f.listeners.size, 0)
})

for (const reason of ['abort', 'disconnect', 'interrupted', 'send-failed'] as const) test(`修复 ${reason} 后停止等待并清理订阅`, async () => {
  const f = sessionFixture(), controller = new AbortController()
  if (reason === 'send-failed') f.state.queue = async () => { throw new Error('发送失败') }
  const running = f.sendPptxRepairBatch('s', '修复', controller.signal)
  const rejected = assert.rejects(running)
  await Promise.resolve()
  if (reason === 'abort') controller.abort()
  if (reason === 'disconnect') { f.state.ready = false; f.update() }
  if (reason === 'interrupted') { f.view.status = 'running'; f.view.messages = [{ role: 'user', queueMessageId: f.requests[0].id }]; f.update(); f.view.status = 'interrupted'; f.update() }
  await rejected
  assert.equal(f.listeners.size, 0)
})
