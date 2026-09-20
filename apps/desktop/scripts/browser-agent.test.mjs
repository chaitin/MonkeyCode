import { test } from 'node:test'
import assert from 'node:assert/strict'
import { EventEmitter } from 'node:events'
import { createServer } from 'node:http'
import { existsSync, mkdtempSync, readFileSync, readdirSync, rmSync, statSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { fileURLToPath } from 'node:url'
import sharp from 'sharp'
import { OhmyagentEngine } from '../../../packages/runtime/src/engines/ohmyagent/engine.ts'
import { BrowserService } from '../src/main/browser/service.ts'
import { BrowserOperationStore } from '../src/main/browser/operations.ts'
import { BROWSER_PROTOCOL_VERSION, BROWSER_TOOL_NAMES } from '@monkeyai/protocol/browser'

const platform = { darwin: 'mac', win32: 'win', linux: 'linux' }[process.platform]
const binary = fileURLToPath(new URL(`../resources/bin/${platform}-${process.arch}/ohmyagent${process.platform === 'win32' ? '.exe' : ''}`, import.meta.url))

test('the real agent sends trusted call IDs, sees browser images, and records artifacts without persisting the host credential', { timeout: 30000 }, async t => {
  if (!existsSync(binary)) { assert.notEqual(process.env.MONKEYAI_REQUIRE_ENGINE, '1', 'build the pinned engine first'); t.skip('engine binary not built'); return }
  const root = mkdtempSync(join(tmpdir(), 'monkeyai-browser-agent-'))
  const engine = new OhmyagentEngine({ bin: binary, profileDir: root })
  t.after(async () => { await engine.stop(); rmSync(root, { recursive: true, force: true }) })
  await engine.start()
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
  const bridge = new Bridge(), store = new BrowserOperationStore(join(root, 'browser'))
  const browser = new BrowserService(bridge, () => store)
  await browser.start()
  t.after(() => browser.close())
  const descriptor = browser.activateRuntime('account')
  const modelRequests = [], engineEvents = [], modelErrors = []
  engine.on('event', event => engineEvents.push(event))
  let step = 0, tabId = ''
  const provider = createServer((req, res) => {
    void (async () => {
      let text = ''
      for await (const chunk of req) text += chunk
      const body = JSON.parse(text)
      modelRequests.push(body)
      if (!body.stream) { res.writeHead(200, { 'Content-Type': 'application/json' }).end(JSON.stringify({ choices: [{ message: { role: 'assistant', content: 'Browser test' } }] })); return }
      // The engine also asks the provider for progress/title summaries. Only
      // requests with tools are agent turns; summaries must not consume steps.
      const agentTurn = Array.isArray(body.tools) && body.tools.length > 0
      if (agentTurn) step++
      const name = step === 1 ? 'CapabilitySearch' : step === 2 ? 'ToolLoad' : 'mcp__monkeyai_browser__browser_screenshot'
      let args = step === 1 ? { query: 'browser_screenshot', kinds: ['tool'] } : { tabId }
      if (agentTurn && step === 2) {
        const result = body.messages.filter(m => m.role === 'tool').flatMap(m => { try { return JSON.parse(m.content).results ?? [] } catch { return [] } }).find(item => item.id === 'tool:mcp:monkeyai_browser:browser_screenshot')
        assert.ok(result, 'browser screenshot is discoverable')
        assert.equal(result.type, 'tool')
        assert.equal(result.load_with, 'ToolLoad')
        args = { ids: [result.id], generation: result.generation }
      }
      if (agentTurn && step === 1) assert.ok(body.tools.some(tool => tool.function.name === 'mcp__monkeyai_browser__browser_tabs'), 'the browser entry point is preloaded')
      if (agentTurn && step <= 3) assert.equal(body.tools.some(tool => tool.function.name === 'mcp__monkeyai_browser__browser_screenshot'), step === 3, 'schema appears only after ToolLoad')
      const callsTool = agentTurn && step <= 3
      const delta = callsTool ? { role: 'assistant', tool_calls: [{ index: 0, id: 'provider-call-' + step, type: 'function', function: { name, arguments: JSON.stringify(args) } }] } : { role: 'assistant', content: 'Browser image received.' }
      res.writeHead(200, { 'Content-Type': 'text/event-stream' })
      for (const [data, reason] of [[delta, null], [{}, callsTool ? 'tool_calls' : 'stop']]) res.write('data: ' + JSON.stringify({ id: 'browser-test', object: 'chat.completion.chunk', choices: [{ index: 0, delta: data, finish_reason: reason }], usage: { prompt_tokens: 10, completion_tokens: 10, total_tokens: 20 } }) + '\n\n')
      res.end('data: [DONE]\n\n')
    })().catch(error => { modelErrors.push(String(error)); if (!res.headersSent) res.writeHead(500).end(JSON.stringify({ error: String(error) })); else res.destroy(error) })
  })
  await new Promise(resolve => provider.listen(0, '127.0.0.1', resolve))
  t.after(async () => { provider.closeAllConnections(); await new Promise(resolve => provider.close(resolve)) })
  const resources = { revision: 1, rules: [], skills: [], experts: [], builtin_tools: {}, mcp_config: { servers: [{ name: 'monkeyai_browser', transport: 'streamable-http', url: descriptor.endpoint, headers: { Authorization: 'Bearer ' + descriptor.bearer }, enabled: true }] } }
  const created = await engine.createSession({ cwd: root, model: 'fixture', permissionMode: 'auto', modelConfig: { name: 'fixture', model: 'fixture', type: 'openai-chat', base_url: `http://127.0.0.1:${provider.address().port}/v1`, api_key: 'fixture-model-key', context_window: 128000, max_output: 1000, supports_images: true }, resourceConfig: resources, preloadTools: ['mcp__monkeyai_browser__browser_tabs'] })
  browser.register({ sessionId: created.sessionId, mode: 'auto', enabled: true, supportsImages: true, tools: BROWSER_TOOL_NAMES })
  bridge.emit('event', 'connection', { kind: 'hello', protocol: BROWSER_PROTOCOL_VERSION, tools: BROWSER_TOOL_NAMES, installationId: 'installation', browser: 'Fixture', version: '1' })
  bridge.tabs = [{ tabId: 1, url: page.url, title: page.title, active: true, windowId: 1 }]
  // The model gets its handle the same way it would in a real conversation.
  const listing = await fetch(descriptor.endpoint, { method: 'POST', headers: { Authorization: 'Bearer ' + descriptor.bearer, 'Content-Type': 'application/json', Accept: 'application/json, text/event-stream' }, body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: 'browser_tabs', arguments: {}, _meta: { session_id: created.sessionId, tool_call_id: 'fixture-list' } } }) })
  tabId = (await listing.json()).result.structuredContent.data[0].id
  // Creation synchronously validates the preloaded entry point. The provider
  // assertions below verify its schema and discover the other tools on demand.
  const stopped = new Promise(resolve => { const listener = info => { engine.off('turnStopped', listener); resolve(info) }; engine.on('turnStopped', listener) })
  await engine.sendMessage(created.sessionId, 'Find browser_screenshot with CapabilitySearch, load it with ToolLoad, then view the shared page and finish.')
  const finished = await stopped
  assert.deepEqual(modelErrors, [], 'the provider fixture must preserve the original assertion failure')
  assert.equal(finished.stopReason, 'complete')
  const screenshotCall = engineEvents.find(event => event.type === 'tool_call' && event.data.name === 'mcp__monkeyai_browser__browser_screenshot')
  assert.ok(screenshotCall, JSON.stringify(engineEvents))
  const callId = screenshotCall.tool_call_id ?? screenshotCall.data.id
  assert.notEqual(callId, 'provider-call-3', 'the model does not choose the operation identity')
  const record = browser.operation({ accountId: 'account', sessionId: created.sessionId }, callId)
  assert.equal(record?.outcome, 'succeeded')
  assert.equal(record.toolCallId, callId)
  assert.equal(record.sessionId, created.sessionId)
  assert.ok(modelRequests.some(body => JSON.stringify(body.messages).includes('data:image/jpeg;base64,' + jpeg.toString('base64'))), 'the model receives the actual MCP image block')
  assert.equal(browser.artifact({ accountId: 'account', sessionId: created.sessionId }, record.artifacts[0].id).data, jpeg.toString('base64'))
  await engine.stop()
  const check = directory => {
    for (const name of readdirSync(directory)) {
      const path = join(directory, name)
      if (statSync(path).isDirectory()) check(path)
      else assert.ok(!readFileSync(path).includes(Buffer.from(descriptor.bearer)), 'host credential must not be persisted: ' + path)
    }
  }
  check(root)
})
