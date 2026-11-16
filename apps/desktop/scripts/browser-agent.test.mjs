/**
 * [INPUT]: 依赖真实 runtime、浏览器能力与显式 WebSocket。
 * [OUTPUT]: 通过真实 ToolSearch 发现截图 Schema，兼容代码结果的 JSON 与分段文本，验证父子代理共享浏览器授权、独立回执与图片产物，以及宿主凭据不落盘。
 * [POS]: 桌面能力集成回归；所有进程使用隔离夹具。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { EventEmitter } from 'node:events'
import { createServer } from 'node:http'
import { existsSync, readFileSync, readdirSync, statSync } from 'node:fs'
import { join } from 'node:path'
import sharp from 'sharp'
import { CapabilityHost } from '@monkeyai/capability-kit'
import { BROWSER_PROTOCOL_VERSION, BROWSER_TOOL_NAMES } from '@monkeyai/protocol/browser'
import { BrowserService } from '../src/main/browser/service.ts'
import { BrowserOperationStore } from '../src/main/browser/operations.ts'
import { browserCapability } from '../src/main/browser/capability.ts'
import { ACCESS_TOKEN, MODEL_ID, REFRESH_TOKEN, startControlPlane } from '../../../packages/contract/src/control-plane.ts'
import { ENGINE_BIN, launchRuntime } from '../../../packages/contract/src/launch.ts'
import { codeSearch, lastCodeResult } from '../../../packages/contract/engine/harness.ts'

// 真引擎 + Go 运行时 + main 的浏览器能力，整条链路：默认代码模式里 ToolSearch 发现截图工具，再在程序里调用，复用父会话的页面，
// 调用带的是引擎定的工具调用 id（不是模型说的那个），截图作为图片回到模型，操作与产物记在浏览器服务里，宿主凭据不落盘。

async function until(check, what) {
  const deadline = Date.now() + 10_000
  while (!(await check())) {
    if (Date.now() > deadline) throw new Error('timed out waiting for ' + what)
    await new Promise(resolve => setTimeout(resolve, 20))
  }
}

/** 目录树里没有任何文件含这段文字 */
function assertNotPersisted(directory, secret) {
  for (const name of readdirSync(directory)) {
    const path = join(directory, name)
    if (statSync(path).isDirectory()) assertNotPersisted(path, secret)
    else assert.ok(!readFileSync(path).includes(Buffer.from(secret)), 'host credential must not be persisted: ' + path)
  }
}

test('the real parent and child agents reach the same browser with separate receipts and no persisted credential', { timeout: 90_000 }, async t => {
  const engineBin = process.env.MONKEYAI_BROWSER_TEST_ENGINE_BIN || ENGINE_BIN
  if (!existsSync(engineBin)) { assert.notEqual(process.env.MONKEYAI_REQUIRE_ENGINE, '1', 'build the pinned engine first'); t.skip('engine binary not built'); return }
  const jpeg = await sharp({ create: { width: 8, height: 8, channels: 3, background: '#387a5d' } }).jpeg().toBuffer()
  const page = { url: 'https://example.test/', title: 'Browser fixture', documentVersion: 'document' }
  class Bridge extends EventEmitter {
    welcome() {}
    tabs = []
    async request(_id, request) {
      if (request.kind === 'list') return { data: this.tabs }
      return request.kind === 'execute' ? { page, image: { mimeType: 'image/jpeg', data: jpeg.toString('base64') } } : { page }
    }
  }
  // 父代理先截图，再委派子代理发现并调用同一个截图工具；摘要请求不消耗代理步骤。
  const modelRequests = [], modelErrors = []
  let step = 0, tabId = ''
  const provider = createServer((req, res) => {
    void (async () => {
      let text = ''
      for await (const chunk of req) text += chunk
      if (req.url !== '/v1/chat/completions') { res.writeHead(404).end(); return }
      const body = JSON.parse(text)
      if (!body.stream) { res.writeHead(200, { 'Content-Type': 'application/json' }).end(JSON.stringify({ choices: [{ message: { role: 'assistant', content: 'Browser test' } }] })); return }
      modelRequests.push(body)
      // 引擎也会向模型要进度与标题摘要；只有带工具表的请求才是代理的一轮，摘要不消耗步数
      const agentTurn = Array.isArray(body.tools) && body.tools.length > 0
      if (agentTurn) step++
      const texts = body.messages.flatMap(message => {
        const calls = Array.isArray(message.tool_calls) ? message.tool_calls.flatMap(call => [call.function?.name, call.function?.arguments].filter(Boolean)) : []
        if (typeof message.content === 'string') return [message.content, ...calls]
        if (!Array.isArray(message.content)) return [...(message.content ? [JSON.stringify(message.content)] : []), ...calls]
        return [...message.content.flatMap(block => block?.text ? [block.text] : block?.image_url?.url ? [block.image_url.url] : []), ...calls]
      })
      const joined = texts.join('\n')
      const isChild = joined.includes('screenshot tab ')
      const delegated = joined.includes('View the shared browser')
      const shot = joined.includes('data:image/jpeg;base64,' + jpeg.toString('base64'))
      let callsTool = agentTurn
      let args = {}
      if (agentTurn) {
        assert.deepEqual(body.tools.map(tool => tool.function.name), ['ExecuteCode'], 'discovery never changes the native tool list')
        // 代码结果把 ToolSearch 的 JSON 再包一层，名字在 output 字符串里，不能按未转义的 "name" 去对原文。
        const toolMessage = [...body.messages].reverse().find(message => message.role === 'tool' && typeof message.content === 'string')
        let codeResult = null
        if (toolMessage) {
          try { codeResult = lastCodeResult(body) } catch { codeResult = { output: toolMessage.content, error: 'unparsed tool result' } }
        }
        let schemas = null
        if (codeResult && !codeResult.error && typeof codeResult.output === 'string') {
          try { const parsed = JSON.parse(codeResult.output); if (Array.isArray(parsed)) schemas = parsed } catch { /* 截图回执不是工具目录 */ }
        }
        const screenshot = schemas?.find(tool => tool?.name === 'mcp__monkey_browser__browser_screenshot')
        if (shot && (isChild || delegated)) callsTool = false
        else if (shot) args = { code: `text((await tools["Agent"](${JSON.stringify({ description: 'View the shared browser', prompt: `Inspect browser_screenshot with ToolSearch, then screenshot tab ${tabId}.`, subagent_type: 'general-purpose' })})).content)` }
        else if (screenshot) {
          assert.ok(codeResult.tool_calls.some(call => call.name === 'ToolSearch' && call.status === 'completed'), 'discovery uses the real ToolSearch tool')
          assert.ok(screenshot.input_schema, 'browser screenshot is discoverable and loaded')
          args = { code: `text((await tools[${JSON.stringify(screenshot.name)}](${JSON.stringify({ tabId })})).content)` }
        } else if (!codeResult) args = codeSearch('mcp__monkey_browser__browser_screenshot').arguments
        else assert.fail('browser screenshot is discoverable and loaded: ' + JSON.stringify(codeResult).slice(0, 800))
      }
      const delta = callsTool ? { role: 'assistant', tool_calls: [{ index: 0, id: 'provider-call-' + step, type: 'function', function: { name: 'ExecuteCode', arguments: JSON.stringify(args) } }] } : { role: 'assistant', content: 'Browser image received.' }
      res.writeHead(200, { 'Content-Type': 'text/event-stream' })
      for (const [data, reason] of [[delta, null], [{}, callsTool ? 'tool_calls' : 'stop']]) res.write('data: ' + JSON.stringify({ id: 'browser-test', object: 'chat.completion.chunk', choices: [{ index: 0, delta: data, finish_reason: reason }], usage: { prompt_tokens: 10, completion_tokens: 10, total_tokens: 20 } }) + '\n\n')
      res.end('data: [DONE]\n\n')
    })().catch(error => { modelErrors.push(String(error)); if (!res.headersSent) res.writeHead(500).end(JSON.stringify({ error: String(error) })); else res.destroy(error) })
  })
  await new Promise(resolve => provider.listen(0, '127.0.0.1', resolve))
  t.after(async () => { provider.closeAllConnections(); await new Promise(resolve => provider.close(resolve)) })

  const cp = await startControlPlane({ gateway: { baseUrl: `http://127.0.0.1:${provider.address().port}/v1`, protocol: 'openai_chat_completions', contextWindow: 128_000, maxOutput: 1000 }, supportsVision: true })
  t.after(() => cp.close())
  const rt = await launchRuntime({ engineBin, serverUrl: cp.url, credentials: { server: cp.url, tokens: { accessToken: ACCESS_TOKEN, refreshToken: REFRESH_TOKEN, expiresAt: new Date(Date.now() + 3600_000).toISOString() } } })
  t.after(() => rt.dispose())
  const ui = await rt.connect({ timeoutMs: 60_000 })
  await ui.request('initialize', { protocolVersion: 1, clientCapabilities: {} })
  await ui.request('_monkeyai/config/sync', {})

  const bridge = new Bridge(), store = new BrowserOperationStore(join(rt.root, 'browser'))
  const browser = new BrowserService(bridge, () => store)
  await browser.start()
  t.after(() => browser.close())
  const descriptor = browser.activateRuntime('account')
  const host = new CapabilityHost({ WebSocket, name: 'test', providers: [browserCapability(() => browser, 'test')], onSessionDeleted() {}, log() {} })
  browser.on('changed', () => host.refresh('browser'))
  t.after(() => host.disconnect())
  host.connect(rt.endpoint)
  await until(async () => (await ui.request('_monkeyai/capabilities/list', {})).capabilities.some(item => item.id === 'browser'), 'browser registration')
  bridge.emit('event', 'connection', { kind: 'hello', protocol: BROWSER_PROTOCOL_VERSION, tools: BROWSER_TOOL_NAMES, installationId: 'installation', browser: 'Fixture', version: '1' })
  bridge.tabs = [{ tabId: 1, url: page.url, title: page.title, active: true, windowId: 1 }]

  // 会话自动装上浏览器能力（runtime 的生命周期请求让浏览器服务登记会话）；模型拿标签页句柄的方式和真实对话一样
  const { sessionId } = await ui.request('session/new', { cwd: rt.workspace, mcpServers: [], _meta: { model: MODEL_ID } })
  const listTabs = async () => {
    const response = await fetch(descriptor.endpoint, { method: 'POST', headers: { Authorization: 'Bearer ' + descriptor.bearer, 'Content-Type': 'application/json', Accept: 'application/json, text/event-stream' }, body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: 'browser_tabs', arguments: {}, _meta: { session_id: sessionId, tool_call_id: 'fixture-list' } } }) })
    const body = await response.json()
    return body.result && !body.result.isError ? body.result.structuredContent.data : null
  }
  let tabs = null
  await until(async () => (tabs = await listTabs()) !== null, 'session registered with the browser service')
  tabId = tabs[0].id

  const result = await ui.request('session/prompt', { sessionId, prompt: [{ type: 'text', text: 'Find browser_screenshot with ToolSearch, screenshot the shared page, then delegate a general-purpose child agent to screenshot the same page and finish.' }] })
  assert.deepEqual(modelErrors, [], 'the provider fixture must preserve the original assertion failure')
  assert.equal(result.stopReason, 'end_turn')
  assert.ok(step >= 5, `parent and child must both search and screenshot, got ${step} turns`)

  // 引擎原始事件里截图调用的 id 由引擎定，浏览器服务按它记录操作与产物
  const sessionsDir = join(rt.profileDir, 'runtime', 'sessions')
  const events = readdirSync(sessionsDir).flatMap(id => {
    const path = join(sessionsDir, id, 'events.jsonl')
    return existsSync(path) ? readFileSync(path, 'utf8').split('\n').filter(Boolean).map(line => JSON.parse(line).message) : []
  })
  const screenshotCall = events.map(message => message.params).find(params => params?.session_id === sessionId && params.type === 'tool_call' && params.data?.name === 'mcp__monkey_browser__browser_screenshot')
  assert.ok(screenshotCall, JSON.stringify(events).slice(0, 2000))
  const callId = screenshotCall.tool_call_id ?? screenshotCall.data.id
  assert.notEqual(callId, 'provider-call-2', 'the model does not choose the operation identity')
  const record = browser.operation({ accountId: 'account', sessionId }, callId)
  assert.equal(record?.outcome, 'succeeded')
  assert.equal(record.toolCallId, callId)
  assert.equal(record.sessionId, sessionId)
  assert.ok(modelRequests.some(body => JSON.stringify(body.messages).includes('data:image/jpeg;base64,' + jpeg.toString('base64'))), 'the model receives the actual MCP image block')
  assert.equal(browser.artifact({ accountId: 'account', sessionId }, record.artifacts[0].id).data, jpeg.toString('base64'))

  const childScreenshot = events.map(message => message.params).find(params => params?.parent_session_id === sessionId && params.type === 'tool_call' && params.data?.name === 'mcp__monkey_browser__browser_screenshot')
  assert.ok(childScreenshot, 'the child must actually call the browser, not just claim success')
  const childId = childScreenshot.session_id, childCallId = childScreenshot.tool_call_id ?? childScreenshot.data.id
  assert.notEqual(childId, sessionId)
  const childRecord = browser.operation({ accountId: 'account', sessionId: childId }, childCallId)
  assert.equal(childRecord?.outcome, 'succeeded')
  assert.equal(browser.operation({ accountId: 'account', sessionId }, childCallId), null)
  assert.equal(browser.artifact({ accountId: 'account', sessionId: childId }, childRecord.artifacts[0].id).data, jpeg.toString('base64'))

  // 宿主凭据只在内存里：运行时停下来之后 profile 与引擎数据里都没有它
  host.disconnect()
  await rt.stop()
  assertNotPersisted(rt.profileDir, descriptor.bearer)
})
