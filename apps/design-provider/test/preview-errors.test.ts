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

test('canvas preview exposes the original renderer error across both MCP services', async t => {
  const message = 'MCP error -32001: Request timed out'
  let renders = 0
  // 只替代 runtime 的渲染转发入口，不依赖与错误透传无关的专家包发布。
  const renderer = await startLoopbackMcp({
    name: 'render-test', authenticate: token => token === 'runtime-test-token',
    routes: { '/cap/monkeyai-render/mcp': statelessMcp({
      name: 'monkeyai-render', version: 'test',
      tools: [{ name: 'render_html', inputSchema: { type: 'object' } }],
      call: async () => { renders++; throw new Error(message) },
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
  }))
  t.after(() => client.close())
  const page = await client.callTool({ name: 'canvas_create_html', arguments: { title: 'Preview', width: 320, height: 240 } })
  assert.equal(page.isError, undefined)
  const created = page.structuredContent as { node: { id: string }; artifact_path: string }
  writeFileSync(join(created.artifact_path, 'index.html'), '<h1>Preview</h1>')
  const result = await client.callTool({ name: 'canvas_capture_preview', arguments: { node_id: created.node.id } })
  const text = (result.content as { type: string; text?: string }[]).find(part => part.type === 'text')?.text
  assert.equal(result.isError, true)
  assert.ok(text?.includes(message), text)
  assert.notEqual(text, 'canvas_preview_failed')
  assert.equal(renders, 1, '超时错误不触发重复截图')
  assert.ok(logs.some(line => line.includes(message)))
})
