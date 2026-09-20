import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { SessionEvent } from '@monkeyai/protocol'
import { OhmyagentEngine } from '../engines/ohmyagent/engine.ts'
import { SessionStore } from '../store/sessions.ts'
import { translateEngineEvent } from './engine-events.ts'

test('real engine transport preserves original messages before projection and excludes credential configuration', { timeout: 10000 }, async (t) => {
  const root = mkdtempSync(join(tmpdir(), 'monkeyai-raw-engine-'))
  const bin = join(root, 'engine.mjs')
  writeFileSync(
    bin,
    `#!/usr/bin/env node
import { createInterface } from 'node:readline'
const send = value => process.stdout.write(JSON.stringify(value) + '\\n')
const notify = (method, params) => send({jsonrpc:'2.0',method,params})
notify('system/ready', {version:'test',protocolVersion:'1',capabilities:['sessionResources']})
createInterface({input:process.stdin}).on('line', line => {
  const r = JSON.parse(line), p = r.params
  if (r.method === 'session/create') {
    if (p.model_config.thinking?.enabled !== true || p.model_config.thinking?.effort !== 'high') throw new Error('thinking configuration was dropped')
    if (JSON.stringify(p.preload_tools) !== JSON.stringify(['mcp__docs__read'])) throw new Error('preload_tools must preserve exact names and remove duplicates')
    send({jsonrpc:'2.0',id:r.id,result:{session_id:'session',model:p.model,configured:p.model_config.api_key === 'engine-secret',resources:{revision:1,state_version:1,items:[]}}})
    return
  }
  if (r.method === 'session/setThinking') {
    send({jsonrpc:'2.0',id:r.id,result:{enabled:p.enabled,effort:p.effort}})
    return
  }
  send({jsonrpc:'2.0',id:r.id,result:{status:'ok'},native_response_field:'preserved'})
  if (r.method === 'session/sendMessage') {
    notify('event/stream', {session_id:'session',type:'user_message',data:{message:p.message},event_id:'native-user-id',timestamp:123})
    notify('event/stream', {session_id:'session',type:'model_delta',data:{text:'hello'},seq:91,source:'user',timestamp:124})
    notify('future/native_notification', {session_id:'session',extra:{nested:[1,2,3]}})
    notify('permission/request', {session_id:'session',request_id:'permission',tool_call_id:'tool',tool:'Read',input:{path:'/file'}})
  }
  if (r.method === 'permission/respond') notify('question/request', {session_id:'session',request_id:'question',questions:[]})
  if (r.method === 'question/respond') notify('turn/stopped', {session_id:'session',source:'user',event_id:'native-event-id',stop_reason:'complete',context_used:29581,context_window:320000,usage:{input_tokens:10,output_tokens:20},subagent_usage:{input_tokens:3,output_tokens:4},future_field:{untouched:true}})
}).on('close', () => process.exit(0))
`,
    { mode: 0o755 },
  )
  const store = new SessionStore(root)
  const engine = new OhmyagentEngine({ bin: process.execPath, args: [bin], profileDir: root })
  const path = join(root, 'runtime', 'sessions', 'session', 'events.jsonl')
  t.after(async () => {
    await engine.stop()
    store.flushAll()
    rmSync(root, { recursive: true, force: true })
  })
  engine.on('message', ({ sessionId, ...record }) => store.record(sessionId, record))
  engine.on('permission', (req) => {
    void engine.respondPermission(req.requestId, true, true)
  })
  engine.on('question', (req) => {
    void engine.respondQuestion(req.requestId, [], true)
  })
  engine.on('event', (event) => {
    // 语义事件回调发生时，原始消息已经在磁盘上。
    assert.ok(readFileSync(path, 'utf8').includes('"type":"' + event.type + '"'))
  })
  const stopped = new Promise<void>((resolve) => engine.on('turnStopped', () => resolve()))
  await engine.start()
  await engine.createSession({
    cwd: '/workspace',
    model: 'model-id',
    resourceConfig: { revision: 1, rules: [], skills: [], experts: [], builtin_tools: {}, mcp_config: { servers: [] } },
    preloadTools: ['mcp__docs__read', 'mcp__docs__read'],
    modelConfig: { name: 'model-id', type: 'anthropic', api_key: 'engine-secret', thinking: { enabled: true, effort: 'high' } },
  })
  store.create({ id: 'session', cwd: '/workspace', model: 'model-id', mode: 'auto', status: 'created', createdAt: new Date().toISOString(), updatedAt: new Date().toISOString() })
  assert.deepEqual(await engine.setThinking('session', { enabled: false }), { enabled: false })
  assert.deepEqual(await engine.setThinking('session', { enabled: true }), { enabled: true })
  assert.deepEqual(await engine.setThinking('session', { enabled: true, effort: 'high' }), { enabled: true, effort: 'high' })
  await engine.sendMessage('session', 'Question')
  await stopped
  const journal = readFileSync(path, 'utf8')
  const records = journal
    .trim()
    .split('\n')
    .map((line) => JSON.parse(line) as SessionEvent)
  assert.deepEqual(records.at(-1)?.message, {
    jsonrpc: '2.0',
    method: 'turn/stopped',
    params: {
      session_id: 'session',
      source: 'user',
      event_id: 'native-event-id',
      stop_reason: 'complete',
      context_used: 29581,
      context_window: 320000,
      usage: { input_tokens: 10, output_tokens: 20 },
      subagent_usage: { input_tokens: 3, output_tokens: 4 },
      future_field: { untouched: true },
    },
  })
  assert.ok(records.some((r) => r.message.method === 'future/native_notification'))
  assert.ok(records.some((r) => r.message.method === 'session/setThinking' && r.message.params?.effort === ''))
  assert.ok(records.some((r) => r.requestMethod === 'session/sendMessage' && r.message.native_response_field === 'preserved'))
  assert.deepEqual(records.find((r) => r.message.method === 'permission/respond')?.message.params, { request_id: 'permission', approved: true, remember: true })
  assert.deepEqual(records.find((r) => r.message.method === 'question/respond')?.message.params, { request_id: 'question', cancelled: true })
  assert.equal(journal.includes('engine-secret'), false)
  assert.equal(journal.includes('session/create'), false)
  assert.equal(journal.includes('_monkeyai/'), false)
  const page = store.page('session')
  assert.equal(page.session.status, 'idle')
  assert.deepEqual(page.session.context, { used: 29581, window: 320000 })
  assert.equal(page.messages.length, 2)
  assert.deepEqual(page.messages[1].parts, [{ type: 'text', text: 'hello' }])
})

test('tool summaries translate into their own outcome fields and never report themselves as unhandled', () => {
  const session = { id: 'session', streamed: '', updatedAt: '2026-09-08T00:00:00Z' }
  const translate = (type: string, data: Record<string, unknown>) =>
    translateEngineEvent({ session_id: 'session', type, data } as never, session, () => undefined)

  // 引擎在 stdio 模式下恒发这两个事件，落到 default 就会一直刷 unhandled 日志
  const progress = translate('tool_progress_summary', { summary: '正在运行测试', sequence: 4, trigger: 'interval', active_tool_call_ids: ['b'] })
  assert.equal(progress.unhandled, undefined)
  assert.deepEqual(progress.updates, [])
  // 只往下传界面用得到的：那句话和判新旧的 sequence
  assert.deepEqual(progress.progress, { summary: '正在运行测试', sequence: 4 })

  const summary = translate('tool_use_summary', { summary: '  检查了认证实现  ', tool_call_ids: ['read', 'grep'] })
  assert.equal(summary.unhandled, undefined)
  assert.deepEqual(summary.toolSummary, { summary: '检查了认证实现', toolCallIds: ['read', 'grep'] })

  // 摘要生成失败时引擎会发空串；空摘要和没有工具的批次都不该产生展示信号，但仍算已识别
  for (const [type, data] of [
    ['tool_use_summary', { summary: '', tool_call_ids: ['read'] }],
    ['tool_use_summary', { summary: '有正文', tool_call_ids: [] }],
    ['tool_progress_summary', { summary: '   ', sequence: 1 }],
  ] as const) {
    const outcome = translate(type, data)
    assert.equal(outcome.unhandled, undefined, type)
    assert.deepEqual(outcome.updates, [])
    assert.equal(outcome.progress ?? outcome.toolSummary, undefined)
  }

  // sequence 缺失或非法时退回 0，不能变成 NaN 让界面的比较永远为假
  assert.equal(translate('tool_progress_summary', { summary: 'x' }).progress!.sequence, 0)
  assert.equal(translate('tool_progress_summary', { summary: 'x', sequence: 'nope' }).progress!.sequence, 0)

  // 真正没见过的类型仍然要报出来
  assert.equal(translate('some_future_event', {}).unhandled, 'some_future_event')
})
