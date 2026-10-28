import assert from 'node:assert/strict'
import { mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import test from 'node:test'
import { Client } from '@modelcontextprotocol/sdk/client/index.js'
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js'
import { startLoopbackMcp, statelessMcp } from '@monkeyai/capability-kit'
import { DesignCapability } from '../src/capability.ts'
import { CanvasStore } from '../src/canvas/store.ts'

for (const mode of ['protocol', 'tool', 'cancel', 'browser']) test(`canvas preview handles ${mode} across both MCP services`, { timeout: 5_000 }, async t => {
  const message = 'MCP error -32001: Request timed out'
  let renders = 0
  let requestId: unknown
  let backend: unknown
  const controller = new AbortController()
  let entered!: () => void, cancelled!: () => void
  const started = new Promise<void>(resolve => { entered = resolve })
  const stopped = new Promise<void>(resolve => { cancelled = resolve })
  // 只替代 runtime 的渲染转发入口，不依赖与错误透传无关的专家包发布。
  const renderer = await startLoopbackMcp({
    name: 'render-test', authenticate: token => token === 'runtime-test-token',
    routes: { '/cap/monkeyai-render/mcp': statelessMcp({
      name: 'monkeyai-render', version: 'test',
      tools: [{ name: 'render_html', inputSchema: { type: 'object' } }],
      call: async (_name, args, context) => {
        renders++; requestId = args.request_id; backend = args.backend
        if (mode === 'cancel' && renders === 1) {
          entered()
          return new Promise((_resolve, reject) => context.signal.addEventListener('abort', () => { cancelled(); reject(context.signal.reason) }, { once: true }))
        }
        if (mode === 'tool') return { isError: true, content: [{ type: 'text', text: message }] }
        throw new Error(message)
      },
    }) },
  })
  t.after(() => renderer.close())
  const cwd = realpathSync(mkdtempSync(join(tmpdir(), 'preview-mcp-errors-')))
  t.after(() => rmSync(cwd, { recursive: true, force: true }))
  const logs: string[] = []
  const capability = new DesignCapability({
    version: 'test', expertDir: fileURLToPath(new URL('../../../packages/design-expert/', import.meta.url)),
    endpoint: () => ({ httpBase: renderer.url('/'), token: 'runtime-test-token' }),
    request: async () => { throw new Error('unexpected runtime request') },
    log: line => logs.push(line),
  })
  await capability.start()
  t.after(() => capability.close())
  new CanvasStore().create(cwd, { id: 'canvas', title: 'Preview errors' })
  capability.sessions.created('session', cwd, { canvasId: 'canvas', localDesignPath: '.monkeyai/design/canvas', designType: 'image' })
  const server = capability.manifest()!.provides.mcp!.find(item => item.name === 'monkeyai-canvas')!
  const client = new Client({ name: 'preview-test', version: '1' })
  await client.connect(new StreamableHTTPClientTransport(new URL(server.url!), {
    requestInit: { headers: { ...server.headers, 'X-MonkeyAI-Session-ID': 'session' } },
    fetch: (url, init) => fetch(url, { ...init, signal: init?.signal ? AbortSignal.any([controller.signal, init.signal]) : controller.signal }),
  }))
  t.after(() => client.close())
  const page = await client.callTool({ name: 'canvas_create_html', arguments: { title: 'Preview', width: 320, height: 240 } })
  assert.equal(page.isError, undefined)
  const created = page.structuredContent as { node: { id: string }; artifact_path: string }
  writeFileSync(join(created.artifact_path, 'index.html'), '<h1>Preview</h1>')
  const pending = client.callTool({ name: 'canvas_capture_preview', arguments: { node_id: created.node.id, ...(mode === 'browser' ? { backend: 'browser' } : {}) } }, undefined, { signal: controller.signal })
  if (mode === 'cancel') {
    const rejected = assert.rejects(pending)
    await started
    controller.abort()
    await rejected
    await stopped
    assert.equal(renders, 1, '取消后不重试截图')
    const next = new Client({ name: 'next-preview', version: '1' })
    await next.connect(new StreamableHTTPClientTransport(new URL(server.url!), { requestInit: { headers: { ...server.headers, 'X-MonkeyAI-Session-ID': 'session' } } }))
    t.after(() => next.close())
    const result = await next.callTool({ name: 'canvas_capture_preview', arguments: { node_id: created.node.id } })
    assert.ok(JSON.stringify(result).includes(message), '共享渲染客户端在另一请求取消后仍可用')
    assert.equal(renders, 2)
    return
  }
  const result = await pending
  const text = (result.content as { type: string; text?: string }[]).find(part => part.type === 'text')?.text
  assert.equal(result.isError, true)
  assert.ok(text?.includes(message), text)
  assert.notEqual(text, 'canvas_preview_failed')
  assert.equal(renders, 1, '超时错误不触发重复截图')
  assert.equal(backend, mode === 'browser' ? 'browser' : undefined, '两层 MCP 完整传递通道选择且默认不切换')
  assert.match(String(requestId), /^[0-9a-f-]{36}$/)
  const traces = logs.filter(line => line.startsWith('[preview-trace] ')).map(line => JSON.parse(line.slice('[preview-trace] '.length)))
  assert.ok(traces.some(event => event.request_id === requestId && event.stage === 'prepare-html' && event.status === 'done'))
  assert.ok(traces.some(event => event.request_id === requestId && (mode === 'tool' ? event.stage === 'render-response' && event.is_error === true : event.stage === 'call-render-html' && event.status === 'error')))
  assert.ok(traces.some(event => event.request_id === requestId && event.stage === 'capture' && event.status === 'error'))
  assert.ok(traces.some(event => event.stage === 'client-ready' && /^[0-9a-f]{32}$/.test(event.client_id ?? '')))
  assert.ok(!JSON.stringify(traces).includes('<h1>Preview</h1>'))
  assert.ok(!JSON.stringify(traces).includes('runtime-test-token'))
  assert.ok(logs.some(line => line.includes(message)))
})
