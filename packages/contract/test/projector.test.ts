/**
 * [INPUT]: 依赖真实 runtime、引擎替身、原始事件日志和投影金样。
 * [OUTPUT]: 验证缓存投影与日志重建产生相同历史，活动时间排除销毁事件。
 * [POS]: 会话存储契约测试；取消前等待金样要求的原始事件边界。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { existsSync, mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { expectGolden } from '../src/golden.ts'
import { client, newSession, prompt, scenario, sessionFiles, turnStarted } from '../src/harness.ts'
import { launchRuntime } from '../src/launch.ts'
import type { Normalizer } from '../src/normalize.ts'
import type { Wire } from '../src/wire.ts'

// 投影对拍（docs/LOCAL-STORAGE.md）：events.jsonl 是唯一的真相，replay.jsonl 与 meta.json 里的检查点只是缓存。
// 一段把假引擎的事件种类都走一遍的对话（文本、放行与拒绝的工具、提问、批次小结、前台与后台子代理、后台命令、出错、取消、
// 改名、置顶、换模式）落盘后：(1) 删掉 replay.jsonl 再起 runtime，读出的历史必须和退出前一样；
// (2) fixtures/projector-v1 是这样一份冻结的事件日志（没有 replay.jsonl），任何实现的投影都要读出同一份历史。
// 冻结的数据不要重新生成；投影规则变了就另加 projector-v2，旧的继续要求能读。UPDATE_FIXTURES=1 只在首次建库时用。

const FIXTURE = fileURLToPath(new URL('../fixtures/projector-v1/', import.meta.url))
const FIXTURE_ROOT = '/nonexistent/monkeyai-projector'

function states(wire: Wire, sessionId: string): { index: number; status: string | undefined; completed: boolean }[] {
  return wire.frames.flatMap((frame, index) => {
    const params = frame.message.params as { sessionId?: string; state?: { status?: string; tasks?: { status: string }[] } } | undefined
    if (frame.direction !== 'in' || frame.message.method !== '_monkeyai/session/state' || params?.sessionId !== sessionId) return []
    return [{ index, status: params.state?.status, completed: params.state?.tasks?.some((task) => task.status === 'completed') ?? false }]
  })
}

/** 后台任务完成会触发一轮通知续跑：等 after 之后任务完成的状态，再等那一轮跑起来、回到空闲（发下一条之前，事件日志的先后才确定） */
async function followUp(wire: Wire, sessionId: string, after: number): Promise<number> {
  const completed = () => states(wire, sessionId).find((state) => state.index > after && state.completed)
  await wire.until(() => completed() !== undefined, 'background task completed')
  const done = completed()!.index
  const running = () => states(wire, sessionId).find((state) => state.index >= done && state.status === 'running')
  await wire.until(() => running() !== undefined, 'notification turn started')
  const started = running()!.index
  const idle = () => states(wire, sessionId).find((state) => state.index > started && state.status === 'idle')
  await wire.until(() => idle() !== undefined, 'notification turn finished')
  return idle()!.index
}

function strings(value: unknown, key: string, out = new Set<string>()): Set<string> {
  if (Array.isArray(value)) for (const item of value) strings(item, key, out)
  else if (value && typeof value === 'object') for (const [k, v] of Object.entries(value)) k === key && typeof v === 'string' ? out.add(v) : strings(v, key, out)
  return out
}

/** 一个会话投影出来的全部视图：列表、历史（eventSeq 不比，重启后 runtime 可以追加自己的状态事件）、大纲、每次工具调用的完整输出 */
async function projection(wire: Wire, sessionId: string): Promise<Record<string, unknown>> {
  const { eventSeq: _, ...messages } = await wire.request('_monkeyai/session/messages', { sessionId, limit: 200 })
  const toolOutputs: Record<string, unknown> = {}
  for (const toolCallId of [...strings(messages, 'toolCallId')].sort()) toolOutputs[toolCallId] = await wire.call('_monkeyai/session/tool_output', { sessionId, toolCallId })
  const { eventSeq: __, ...outline } = await wire.request('_monkeyai/session/outline', { sessionId })
  return { list: await wire.request('session/list', {}), messages, outline, toolOutputs }
}

/** 子会话目录的名字是随机的：先归一化主会话（它的事件按先后提到各个子会话），再按编号顺序归一化子会话，首次出现的编号才稳定 */
function normalizedFiles(n: Normalizer, files: Record<string, unknown>, mainId: string): Record<string, unknown> {
  const out: Record<string, unknown> = {}
  const entries = Object.entries(files)
  for (const [key, value] of entries.filter(([key]) => key.startsWith(mainId + '/'))) out[n.text(key)] = n.value(value)
  const rest = entries.filter(([key]) => !key.startsWith(mainId + '/')).map(([key, value]) => [n.text(key), value] as const).sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))
  for (const [label, value] of rest) out[label] = n.value(value)
  return out
}

/** 把这次的会话目录冻结成 fixture：只留 events.jsonl 与 meta.json，临时目录换成固定的假路径 */
function freeze(sessionDir: string, sessionId: string, root: string): void {
  const target = join(FIXTURE, 'runtime', 'sessions', sessionId)
  mkdirSync(target, { recursive: true })
  for (const name of ['events.jsonl', 'meta.json']) writeFileSync(join(target, name), readFileSync(join(sessionDir, name), 'utf8').split(root).join(FIXTURE_ROOT))
}

test('a rich conversation projects the same from the replay cache and from the event log alone', { timeout: 90_000 }, async (t) => {
  const { rt, cp, n } = await scenario(t)
  const wire = await client(rt)
  let decision = 'allow'
  wire.handle('session/request_permission', () => ({ outcome: { outcome: 'selected', optionId: decision } }))
  wire.handle('_monkeyai/session/question', (params) => {
    const [question] = params.questions as { header: string; question: string }[]
    return { answers: [{ header: question!.header, question: question!.question, selected: ['乙'] }] }
  })
  const sessionId = await newSession(wire, rt)
  await wire.request('session/set_mode', { sessionId, modeId: 'default' })
  await prompt(wire, sessionId, 'echo:第一轮 👋 こんにちは')
  await prompt(wire, sessionId, 'tool:Read:文件内容')
  decision = 'reject'
  await prompt(wire, sessionId, 'tool:Write')
  await prompt(wire, sessionId, 'question:选择|要哪一个？|甲,乙')
  await prompt(wire, sessionId, 'summary:检查了代码')
  await prompt(wire, sessionId, 'agent:探索:子代理结果')
  let mark = wire.frames.length
  await prompt(wire, sessionId, 'bgagent:后台探索:80')
  mark = await followUp(wire, sessionId, mark)
  await prompt(wire, sessionId, 'background:构建:80')
  await followUp(wire, sessionId, mark)
  await wire.call('session/prompt', { sessionId, prompt: [{ type: 'text', text: 'error:模型服务不可用' }] })
  const started = wire.frames.length
  const hanging = prompt(wire, sessionId, 'hang')
  await turnStarted(wire, sessionId, started)
  // UI 回显可早于引擎 user_message。金样要求后者先于 cancel，显式等到日志边界。
  const log = join(rt.profileDir, 'runtime', 'sessions', sessionId, 'events.jsonl')
  const nativeInputRecorded = () => readFileSync(log, 'utf8').split('\n').slice(0, -1).some(line => {
    const event = JSON.parse(line) as { message: { method?: string; params?: { type?: string; data?: { message?: string } } } }
    return event.message.method === 'event/stream' && event.message.params?.type === 'user_message' && event.message.params.data?.message === 'hang'
  })
  const deadline = Date.now() + 5000
  while (!nativeInputRecorded() && Date.now() < deadline) await new Promise(resolve => setTimeout(resolve, 10))
  assert.ok(nativeInputRecorded(), 'engine input must be recorded before cancellation')
  wire.notify('session/cancel', { sessionId })
  assert.equal((await hanging).stopReason, 'cancelled')
  await wire.request('_monkeyai/session/rename', { sessionId, title: '投影金样' })
  await wire.request('_monkeyai/session/flags', { sessionId, pinned: true })
  await wire.request('session/set_mode', { sessionId, modeId: 'plan' })
  const before = n.value(await projection(wire, sessionId))
  assert.equal(await rt.stop(), 0)
  const files = JSON.parse(JSON.stringify(normalizedFiles(n, sessionFiles(rt.profileDir), sessionId)).replace(/"(events_offset|replay_bytes)":\d+/g, '"$1":"<bytes>"')) as Record<string, unknown>
  expectGolden('projector-storage', files)

  const sessionDir = join(rt.profileDir, 'runtime', 'sessions', sessionId)
  if (process.env.UPDATE_FIXTURES === '1') freeze(sessionDir, sessionId, rt.root)
  // 只留事件日志：历史得从头重建，结果不能有差别
  rmSync(join(sessionDir, 'replay.jsonl'))
  const eventsBefore = readFileSync(join(sessionDir, 'events.jsonl'), 'utf8').split('\n').filter(Boolean).length
  const again = await launchRuntime({ root: rt.root, serverUrl: cp!.url })
  try {
    assert.deepEqual(n.value(await projection(await client(again), sessionId)), before)
    // 重建只写缓存：事件日志一行不多
    assert.equal(readFileSync(join(sessionDir, 'events.jsonl'), 'utf8').split('\n').filter(Boolean).length, eventsBefore)
  } finally {
    await again.dispose()
  }
})

test('a frozen event log without a replay cache projects to the same history', { timeout: 60_000 }, async (t) => {
  const ids = readdirSync(join(FIXTURE, 'runtime', 'sessions'))
  const { rt } = await scenario(t, { profileFrom: FIXTURE })
  const wire = await client(rt)
  const read: Record<string, unknown> = {}
  for (const sessionId of ids) {
    assert.ok(!existsSync(join(rt.profileDir, 'runtime', 'sessions', sessionId, 'replay.jsonl')), 'the fixture carries no replay cache')
    read[sessionId] = await projection(wire, sessionId)
  }
  // 不归一化 id 与时间：updatedAt 排除销毁事件，其余固定值保持原样。游标的格式由实现决定。
  const text = JSON.stringify(read).split(rt.root).join('<root>').replace(/"(cursor|olderCursor|newerCursor)":"[^"]*"/g, '"$1":"<cursor>"')
  expectGolden('projector-v1', JSON.parse(text))

  // 重建只写缓存，事件日志不动
  await rt.stop()
  for (const sessionId of ids) {
    const path = join('runtime', 'sessions', sessionId, 'events.jsonl')
    assert.equal(readFileSync(join(rt.profileDir, path), 'utf8'), readFileSync(join(FIXTURE, path), 'utf8'), path)
  }
})
