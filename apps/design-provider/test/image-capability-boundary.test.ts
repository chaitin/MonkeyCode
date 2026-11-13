/**
 * [INPUT]: 依赖真实桌面渲染 MCP、设计能力和 UI/Agent 工具客户端。
 * [OUTPUT]: 验证跨 MCP 图片错误、自动分层零模型调用及工程素材导入降级。
 * [POS]: 图片能力端到端错误回归；仅注入像素执行失败，不启动浏览器或模型。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { Client } from '@modelcontextprotocol/sdk/client/index.js'
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js'
import { imageUnavailable, imageCapabilityResultFailure } from '@monkeyai/protocol'
import { renderCapability } from '../../desktop/src/main/capabilities/render.ts'
import { DesignCapability } from '../src/capability.ts'
import { CanvasStore } from '../src/canvas/store.ts'
import { imageProcessing } from '../src/media/image-processing.ts'

test('desktop image failure crosses render, design, UI and Agent without degrading the design executor', { timeout: 10_000 }, async t => {
  let renders = 0
  const renderer = renderCapability({ version: 'test', accountId: () => 'account', log: () => {}, render: async () => { renders++; throw imageUnavailable('desktop_image', 'unsupported_cpu') } })
  await renderer.start(); t.after(() => renderer.close())
  const renderServer = renderer.manifest()!.provides.mcp![0]!
  const originalFetch = globalThis.fetch
  t.mock.method(globalThis, 'fetch', (url: Parameters<typeof fetch>[0], init?: Parameters<typeof fetch>[1]) => {
    if (!String(url).startsWith('http://127.0.0.1:1/cap/monkeyai-render/')) return originalFetch(url, init)
    const headers = new Headers(init?.headers)
    for (const [key, value] of Object.entries(renderServer.headers ?? {})) headers.set(key, value)
    return originalFetch(renderServer.url!, { ...init, headers })
  })
  const cwd = realpathSync(mkdtempSync(join(tmpdir(), 'image-capability-boundary-')))
  t.after(() => rmSync(cwd, { recursive: true, force: true }))
  const capability = new DesignCapability({
    version: 'test', expertDir: fileURLToPath(new URL('../../../packages/design-expert/', import.meta.url)),
    endpoint: () => ({ httpBase: 'http://127.0.0.1:1', token: 'test' }), request: async () => { throw new Error('unexpected runtime call') }, log: () => {},
  })
  await capability.start(); t.after(() => capability.close())
  new CanvasStore().create(cwd, { id: 'canvas', title: 'Image isolation' })
  capability.sessions.created('session', cwd, { canvasId: 'canvas', localDesignPath: '.monkeyai/design/canvas', designType: 'image' })
  const client = async (name: string) => {
    const server = capability.manifest()!.provides.mcp!.find(server => server.name === name)!
    const connection = new Client({ name: 'image-test', version: '1' })
    await connection.connect(new StreamableHTTPClientTransport(new URL(server.url!), { requestInit: { headers: { ...server.headers, 'X-MonkeyAI-Session-ID': 'session' } } }))
    t.after(() => connection.close())
    return connection
  }
  const agent = await client('monkeyai-canvas'), ui = await client('monkeyai-design')
  const page = await agent.callTool({ name: 'canvas_create_html', arguments: { title: 'Image isolation', width: 320, height: 240 } })
  const created = page.structuredContent as { node: { id: string }; artifact_path: string }
  writeFileSync(join(created.artifact_path, 'index.html'), '<h1>Image isolation</h1>')
  const before = imageProcessing.snapshot()
  const agentResult = await agent.callTool({ name: 'canvas_capture_preview', arguments: { node_id: created.node.id, backend: 'browser' } })
  const expected = imageUnavailable('desktop_image', 'unsupported_cpu').failure
  assert.deepEqual(imageCapabilityResultFailure(agentResult), expected, JSON.stringify(agentResult))
  assert.equal(renders, 1, '每次明确调用只有一次截图，没有自动重放')
  assert.deepEqual(imageProcessing.snapshot(), before, '桌面故障不改写设计执行端状态')
  t.mock.method(imageProcessing, 'require', async () => { throw imageUnavailable('design_image', 'load_failed') })
  const uiResult = await ui.callTool({ name: 'canvas_create_image', arguments: { sessionId: 'session', x: 0, y: 0 } })
  assert.deepEqual(imageCapabilityResultFailure(uiResult), imageUnavailable('design_image', 'load_failed').failure)
})

test('unsupported image processing blocks automatic layering and preserves project import errors', { timeout: 10_000 }, async t => {
  const cwd = realpathSync(mkdtempSync(join(tmpdir(), 'image-capability-ui-')))
  t.after(() => rmSync(cwd, { recursive: true, force: true }))
  const calls: string[] = []
  const capability = new DesignCapability({
    version: 'test', expertDir: fileURLToPath(new URL('../../../packages/design-expert/', import.meta.url)),
    endpoint: () => null, log: () => {},
    request: async <T>(method: string): Promise<T> => {
      calls.push(method)
      if (method === '_monkeyai/session/workspace') return { cwd, model: 'vision', supportsImages: true } as T
      if (method === 'session/new') return { sessionId: 'layer-agent' } as T
      if (method === 'session/prompt') return { stopReason: 'end_turn' } as T
      throw new Error(`unexpected runtime call: ${method}`)
    },
  })
  await capability.start(); t.after(() => capability.close())
  new CanvasStore().create(cwd, { id: 'canvas', title: 'Image degradation' })
  capability.sessions.created('session', cwd, { canvasId: 'canvas', localDesignPath: '.monkeyai/design/canvas', designType: 'image' }, true)
  const originalRequire = imageProcessing.require.bind(imageProcessing)
  const bytes = await (await originalRequire())({ create: { width: 2, height: 2, channels: 4, background: '#abc' } }).png().toBuffer()
  const sourcePath = join(cwd, 'source.png')
  writeFileSync(sourcePath, bytes)
  const image = await capability.canvas.createImage('session', { sourcePath, x: 0, y: 0 })
  const project = await capability.canvas.createMediaProject('session', { projectKind: 'video', x: 200, y: 0 })
  const before = (await capability.canvas.get('session')).document
  const server = capability.manifest()!.provides.mcp!.find(server => server.name === 'monkeyai-design')!
  const ui = new Client({ name: 'image-ui-test', version: '1' })
  await ui.connect(new StreamableHTTPClientTransport(new URL(server.url!), { requestInit: { headers: { ...server.headers, 'X-MonkeyAI-Session-ID': 'session' } } }))
  t.after(() => ui.close())
  let blocked = true
  t.mock.method(imageProcessing, 'require', async () => {
    if (blocked) throw imageUnavailable('design_image', 'unsupported_cpu')
    return originalRequire()
  })

  await t.test('automatic layering rejects before runtime lookup or Agent submission', async () => {
    const result = await ui.callTool({ name: 'canvas_media', arguments: { sessionId: 'session', nodeId: image.node.id, action: 'extract_layers' } })
    assert.deepEqual(calls, [], '不兼容时不得创建 Agent 会话或调用模型')
    assert.deepEqual(imageCapabilityResultFailure(result), { ...imageUnavailable('design_image', 'unsupported_cpu').failure, submitted: false })
    assert.deepEqual((await capability.canvas.get('session')).document, before)
  })

  await t.test('project raster import preserves the capability failure without changing the canvas', async () => {
    const result = await ui.callTool({ name: 'canvas_import_project_source', arguments: { sessionId: 'session', nodeId: project.node.id, kind: 'image', name: 'source.png', dataUrl: `data:image/png;base64,${bytes.toString('base64')}` } })
    assert.deepEqual(imageCapabilityResultFailure(result), imageUnavailable('design_image', 'unsupported_cpu').failure)
    assert.deepEqual((await capability.canvas.get('session')).document, before)
  })

  await t.test('SVG and audio project imports remain available without image processing', async () => {
    for (const [kind, mimeType, content] of [
      ['image', 'image/svg+xml', '<svg xmlns="http://www.w3.org/2000/svg" width="2" height="2"><rect width="2" height="2"/></svg>'],
      ['audio', 'audio/wav', 'RIFF0000WAVEdata'],
    ] as const) {
      const result = await ui.callTool({ name: 'canvas_import_project_source', arguments: { sessionId: 'session', nodeId: project.node.id, kind, name: 'source', dataUrl: `data:${mimeType};base64,${Buffer.from(content).toString('base64')}` } })
      assert.notEqual(result.isError, true, JSON.stringify(result))
      assert.ok((result.structuredContent as { result: { source: string } }).result.source.startsWith('assets/'))
    }
    assert.deepEqual((await capability.canvas.get('session')).document, before)
  })

  await t.test('malformed raster data still returns the original input error', async () => {
    blocked = false
    const result = await ui.callTool({ name: 'canvas_import_project_source', arguments: { sessionId: 'session', nodeId: project.node.id, kind: 'image', name: 'bad.png', dataUrl: 'data:image/png;base64,YmFk' } })
    assert.equal(result.isError, true)
    assert.equal(imageCapabilityResultFailure(result), null)
    assert.match(JSON.stringify(result), /invalid_canvas_media_clip/)
  })
})
