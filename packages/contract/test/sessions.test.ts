/**
 * [INPUT]: 依赖隔离的执行设备、账号目录替身、ACP 客户端和会话金样。
 * [OUTPUT]: 验证会话生命周期、后台任务停止，及旧目录下思考偏好的保存与继承。
 * [POS]: 会话公开协议的黑盒回归，跨客户端核对设备状态。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { expectGolden } from '../src/golden.ts'
import { client, newSession, prompt, scenario, transcript } from '../src/harness.ts'
import { jsonFile, MODEL_ID } from '../src/control-plane.ts'

// 会话的一生：新建、对话、列表、历史、大纲、改名、置顶、换模式、关闭，另一个客户端载入回放并接着对话，最后删除。
// 两个连接各自的往来都入金样：广播给其他客户端的通知也是契约。

test('a session from creation to deletion, seen from two clients', { timeout: 60_000 }, async (t) => {
  const { rt, n } = await scenario(t)
  const first = await client(rt)
  const sessionId = await newSession(first, rt)
  assert.equal((await prompt(first, sessionId, 'echo:hello world')).stopReason, 'end_turn')
  await first.call('session/list', {})
  await first.call('_monkeyai/session/messages', { sessionId, limit: 10 })
  await first.call('_monkeyai/session/outline', { sessionId })
  await first.call('_monkeyai/session/rename', { sessionId, title: '  改个名字 🎉  ' })
  await first.call('_monkeyai/session/flags', { sessionId, pinned: true })
  await first.call('session/set_mode', { sessionId, modeId: 'plan' })
  await first.call('session/close', { sessionId })
  const before = first.frames.length

  const second = await client(rt)
  const from = second.frames.length
  await second.call('session/load', { sessionId, cwd: rt.workspace, mcpServers: [] })
  assert.equal((await prompt(second, sessionId, 'echo:again')).stopReason, 'end_turn')
  await second.call('session/list', {})
  await second.call('session/delete', { sessionId })
  await second.call('session/list', {})
  await first.until(() => first.notifications('_monkeyai/session/deleted').length > 0, 'deletion broadcast')

  expectGolden('session-lifecycle', {
    first: transcript(first, n, 0, before),
    firstWhileSecondWorks: transcript(first, n, before),
    second: transcript(second, n, from),
  })
})

test('旧目录里的自建模型可记住 medium，新会话继承显式选择', async t => {
  const mine = {
    id: MODEL_ID, model: 'deepseek-flash', display_name: 'deepseek-flash', protocol: 'anthropic',
    ownership_type: 'user', user: { id: 'owner', name: 'Owner' }, credit_multiplier: 1,
    context_window_tokens: 200000, max_output_tokens: 32000, supports_vision: true, supports_reasoning: false,
  }
  const catalog = { version: 'legacy', model_gateway: { base_url: 'https://gateway.invalid/v1', authentication: 'api_key' }, models: [mine] }
  const { rt } = await scenario(t, { resources: { files: { '/api/v1/models': jsonFile(catalog) } } })
  const wire = await client(rt)
  const thinking = { enabled: true, effort: 'medium' }
  const receipt = await wire.request('_monkeyai/preferences/model-thinking/set', { model: MODEL_ID, thinking })
  assert.deepEqual(receipt, { model: MODEL_ID, thinking })

  const next = await client(rt)
  const config = await next.request<{ models: { thinking: Record<string, unknown> } }>('_monkeyai/config/get', {})
  assert.deepEqual(config.models.thinking[MODEL_ID], thinking)
  const created = await next.request<{ _meta: { thinking: unknown } }>('session/new', { cwd: rt.workspace, mcpServers: [], _meta: { model: MODEL_ID } })
  assert.deepEqual(created._meta.thinking, thinking)
})

for (const type of ['process', 'agent'] as const) test(`manually stopping a background ${type} updates its state without waking the parent`, { timeout: 60_000 }, async t => {
  const { rt } = await scenario(t)
  const wire = await client(rt)
  const sessionId = await newSession(wire, rt)
  await prompt(wire, sessionId, `${type === 'process' ? 'background' : 'bgagent'}:long job:5000`)
  type Task = { id: string; type: string; status: string; sessionId?: string }
  type Message = { parts: { type: string }[] }
  const history = await wire.request<{ session: { tasks: Task[] }; messages: Message[] }>('_monkeyai/session/messages', { sessionId })
  const task = history.session.tasks.find(task => task.type === type && task.status === 'running')!
  assert.ok(task)
  const from = wire.frames.length
  if (type === 'agent') {
    assert.ok(task.sessionId)
    wire.notify('session/cancel', { sessionId: task.sessionId })
  } else {
    const result = await wire.request<{ stopped: boolean }>('_monkeyai/session/task', { sessionId, taskId: task.id, action: 'cancel' })
    assert.equal(result.stopped, true)
  }
  await wire.until(() => wire.frames.slice(from).some(frame => {
    const params = frame.message.params as { sessionId?: string; state?: { tasks?: Task[] } } | undefined
    return frame.direction === 'in' && frame.message.method === '_monkeyai/session/state'
      && params?.sessionId === sessionId && params.state?.tasks?.some(item => item.id === task.id && item.status === 'stopped')
  }), 'task is stopped in the parent session')
  const cancellation = rt.engineLog().find(entry => entry.direction === 'in' && entry.message.method === (type === 'agent' ? 'subagent/cancel' : 'task/cancel'))
  assert.equal((cancellation?.message.params as { suppress_continuation?: boolean } | undefined)?.suppress_continuation, true)
  const settled = await wire.request<{ session: { status: string; tasks: Task[] }; messages: Message[] }>('_monkeyai/session/messages', { sessionId })
  assert.equal(settled.session.status, 'idle')
  assert.equal(settled.session.tasks.find(item => item.id === task.id)?.status, 'stopped')
  // 停止通知仍以 thought 展示；不能把宿主生成的状态文案误认成模型续跑。
  const modelParts = (messages: Message[]) => messages.flatMap(message => message.parts.filter(part => part.type !== 'thought'))
  assert.deepEqual(modelParts(settled.messages), modelParts(history.messages), 'stopping does not add model output')
  assert.equal(rt.engineLog().filter(entry => entry.direction === 'out' && entry.message.method === 'turn/started' && (entry.message.params as { source?: string } | undefined)?.source === 'notification').length, 0)
  if (type === 'agent') {
    const child = await wire.request<{ session: { status: string } }>('_monkeyai/session/messages', { sessionId: task.sessionId })
    assert.equal(child.session.status, 'interrupted')
  }
  assert.equal((await prompt(wire, sessionId, 'echo:continue on user input')).stopReason, 'end_turn')
})

test('archiving stops the current session and its background work', { timeout: 60_000 }, async t => {
  const { rt } = await scenario(t)
  const wire = await client(rt)
  const sessionId = await newSession(wire, rt)
  await prompt(wire, sessionId, 'background:serve:5000')
  await prompt(wire, sessionId, 'bgagent:long job:5000')
  type Task = { id: string; type: string; status: string; sessionId?: string }
  const tasks = async () => (await wire.request<{ session: { tasks?: Task[] } }>('_monkeyai/session/messages', { sessionId, limit: 10 })).session.tasks ?? []
  assert.equal((await tasks()).filter(task => task.status === 'running').length, 2)

  const archived = await wire.request<{ archivedAt: string | null }>('_monkeyai/session/flags', { sessionId, archived: true })
  assert.ok(archived.archivedAt)
  assert.ok((await tasks()).every(task => task.status !== 'running'))
  const cancellations = rt.engineLog().filter(entry => entry.direction === 'in' && (entry.message.method === 'task/cancel' || entry.message.method === 'subagent/cancel'))
  assert.deepEqual(cancellations.map(entry => entry.message.method).sort(), ['subagent/cancel', 'task/cancel'])
  assert.ok(cancellations.every(entry => {
    const params = entry.message.params as { host_only?: boolean; suppress_continuation?: boolean } | undefined
    return params?.host_only === true && params.suppress_continuation === undefined
  }))
})
