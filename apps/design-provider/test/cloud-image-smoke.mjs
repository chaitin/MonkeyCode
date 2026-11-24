/**
 * [INPUT]: 依赖 standalone 测试中转、测试票据、注册时限、单文件设计组件与模型替身。
 * [OUTPUT]: 验证远端注册、海报案例、图片任务、模型失效、在线恢复通知和重连后的原图读取。
 * [POS]: 发行验收的控制端；只使用工作台公开的 ACP、MCP 和文件入口。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
import assert from 'node:assert/strict'
import { basename } from 'node:path'
import { randomUUID } from 'node:crypto'
import { on, once } from 'node:events'
import { readdir, readFile } from 'node:fs/promises'
import { setTimeout as delay } from 'node:timers/promises'
import { Client } from '@modelcontextprotocol/sdk/client/index.js'
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js'

// 只在隔离容器内停止测试 runtime 自己的设计子进程。
async function stopTestProvider(runtimePID) {
  const tasks = '/proc/' + runtimePID + '/task'
  for (const thread of await readdir(tasks)) {
    let children
    try {
      children = await readFile(tasks + '/' + thread + '/children', 'utf8')
    } catch { continue }
    for (const child of children.trim().split(/\s+/).filter(Boolean)) {
      const command = await readFile('/proc/' + child + '/cmdline', 'utf8').catch(() => '')
      // 取 guest 命令的末尾三个参数，兼容 binfmt 在前面附加 QEMU 与程序路径。
      const [node, entry, mode] = command.split('\0').slice(-4, -1)
      if (node && basename(node) === 'monkeyai-node' && entry && basename(entry) === 'design.cjs' && mode === '--standalone') {
        process.kill(Number(child), 'SIGTERM')
        return
      }
    }
  }
  throw new Error('找不到测试 runtime 的设计子进程')
}

async function run() {
  const input = []
  for await (const chunk of process.stdin) input.push(chunk)
  const { base, token, workspace, runtimePID, registrationTimeoutMs } = JSON.parse(Buffer.concat(input).toString())
  const request = (url, options = {}) => {
    const headers = new Headers(options.headers)
    headers.set('Authorization', 'Bearer ' + token)
    return fetch(url, { ...options, headers })
  }
  const connectACP = () => new WebSocket(base.replace('http:', 'ws:') + 'acp', ['monkeyai.v1', 'monkeyai.token.' + token])
  let socket = connectACP()
  await once(socket, 'open')
  async function rpc(method, params) {
    const id = randomUUID()
    const result = new Promise((resolve, reject) => {
      const listener = ({data}) => {
        const response = JSON.parse(data)
        if (response.id !== id) return
        socket.removeEventListener('message', listener)
        if (response.error) reject(new Error(method + ' ' + JSON.stringify(response.error)))
        else resolve(response.result)
      }
      socket.addEventListener('message', listener)
    })
    socket.send(JSON.stringify({jsonrpc:'2.0', method, id, params}))
    return result
  }
  const open = async phase => {
    const client = new Client({name:'cloud-image-smoke', version:'1'})
    const transport = new StreamableHTTPClientTransport(new URL('cap/monkeyai-design/mcp', base), { fetch: request })
    await client.connect(transport).catch(cause => {
      throw new Error(phase + '连接设计 MCP 失败', { cause })
    })
    return client
  }
  await rpc('initialize', { protocolVersion: 1 })
  const started = performance.now()
  const report = message => process.stderr.write(`[cloud-design +${((performance.now() - started) / 1000).toFixed(1)}s] ${message}\n`)
  async function waitDesign() {
    report(`等待设计组件首次注册，时限 ${registrationTimeoutMs / 1000} 秒`)
    let state
    do {
      const snapshot = await rpc('_monkeyai/capabilities/list', {})
      const design = snapshot.capabilities.find(cap => cap.id === 'design')
      state = design?.state ?? '未注册'
      if (state === 'ready') return design
      await delay(250)
    } while (performance.now() - started < registrationTimeoutMs)
    throw new Error(`设计组件首次注册超时，最后状态为 ${state}`)
  }
  const status = await waitDesign()
  report('设计组件已注册，开始验收图片生成')
  const tools = status.remoteTools['monkeyai-design']
  assert.ok(tools.includes('canvas_create_image') && !tools.includes('canvas_export_pptx'))
  let client = await open('首次注册后')
  const read = async (name, args) => {
    const result = await client.callTool({ name, arguments: args }).catch(cause => {
      throw new Error('读取设计工具失败: ' + name, { cause })
    })
    assert.ok(!result.isError, JSON.stringify(result.content))
    return result.structuredContent.result
  }
  let features
  for (let i = 0; i < 100; i++) {
    features = await read('design_features', {})
    if (features.features.imageProcessing.state === 'available') break
    await delay(100)
  }
  assert.equal(features.features.imageProcessing.state, 'available', JSON.stringify(features))
  const catalog = await read('design_catalog', { designType:'image', kind:'template' })
  assert.ok(catalog.templates.some(item => item.ref.id === 'poster'), JSON.stringify(catalog).slice(0,600))
  let expertReady = false
  for (let i = 0; i < 100 && !expertReady; i++) {
    const response = await request(new URL('read/config', base), {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ method: '_monkeyai/config/get', params: {} }),
    })
    assert.equal(response.status, 200)
    const { result: config } = await response.json()
    expertReady = config.expertSummaries.some(expert => expert.id === 'monkeyai-design')
    if (!expertReady) await delay(100)
  }
  assert.ok(expertReady, '随包的图片专家须出现在可选专家目录')
  const selection = {
    designType: 'image', designTypeSource: 'user', initialArtifactType: 'poster',
    templateRef: null, designSystemRef: null, mediaModelId: null,
  }
  const { sessionId, _meta } = await rpc('session/new', {
    cwd: workspace, mcpServers: [],
    _meta: {
      operationId: randomUUID(), profile: 'monkeyai-design', model: 'standalone-model',
      mediaModels: { image: 'smoke-image' }, capabilities: { design: selection },
    },
  })
  assert.ok(sessionId)
  assert.equal(_meta.mediaImageModelId, 'smoke-image')
  const canvas = async () => (await read('canvas_get', {sessionId})).document
  async function write(name, args) {
    const operationId = randomUUID()
    const revision = (await canvas()).revision ?? 0
    const body = {
      jsonrpc: '2.0', id: operationId, method: 'tools/call',
      params: {
        name, arguments: { sessionId, ...args },
        _meta: { monkeyaiOperation: { operationId, expectedRevision: revision } },
      },
    }
    const response = await request(new URL('cap/monkeyai-design/mcp', base), {
      method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body),
    })
    const reply = await response.json()
    assert.ok(reply.result?.structuredContent?.operation, JSON.stringify(reply))
    for (let i = 0; i < 200; i++) {
      const record = await rpc('_monkeyai/operations/get', { operationId })
      if (record.state === 'completed') return
      if (!['accepted', 'running'].includes(record.state)) throw Object.assign(new Error(name + ' ' + JSON.stringify(record.error)), { record })
      await delay(100)
    }
    throw new Error('设计操作超时 ' + name)
  }
  async function readImage(nodeId) {
    const node = (await canvas()).nodes.find(item => item.id === nodeId)
    assert.ok(node?.source && !node.empty, JSON.stringify(node))
    const state = await read('design_state', { sessionId })
    const link = await rpc('_monkeyai/workspace/link', {
      sessionId, path: state.localDesignPath + '/' + node.source, purpose: 'resource',
    })
    const path = new URL(link.url).pathname
    const file = await request(new URL('files/' + path.split('/files/').pop(), base))
    assert.equal(file.status, 200)
    return Buffer.from(await file.arrayBuffer())
  }
  await write('canvas_create_image', { x: 0, y: 0, width: 256, height: 256 })
  const nodeId = (await canvas()).nodes[0].id
  await write('canvas_generate_media', { nodeId, kind: 'image', prompt: '测试海报', parameters: {} })
  const original = await readImage(nodeId)
  assert.deepEqual([...original.subarray(0, 8)], [137, 80, 78, 71, 13, 10, 26, 10])
  await write('canvas_create_image', { x: 300, y: 0, width: 256, height: 256 })
  const missingNode = (await canvas()).nodes.find(node => node.id !== nodeId).id
  await assert.rejects(write('canvas_generate_media', { nodeId: missingNode, kind: 'image', model: 'removed-image-model', prompt: '测试失效模型', parameters: {} }), error =>
    error.record?.state === 'failed' && error.record.error?.data?.reason === 'media_model_not_configured' && error.record.error.data.submitted === false)
  await client.close()
  report('图片生成已通过，等待设计组件重启')
  const changes = on(socket, 'message', { signal: AbortSignal.timeout(registrationTimeoutMs) })
  await stopTestProvider(runtimePID)
  let withdrawn = false
  for await (const [event] of changes) {
    const message = JSON.parse(event.data)
    if (message.method !== '_monkeyai/capabilities/changed') continue
    const design = message.params.capabilities.find(entry => entry.id === 'design')
    if (!design && !withdrawn) {
      withdrawn = true
      report('已收到设计能力撤回通知，等待重新注册')
    }
    if (withdrawn && design?.available === true && design.state === 'ready') break
  }
  assert.ok(withdrawn)
  report('设计组件已重新注册，开始验收重连')
  client = await open('设计子进程重启后')
  await write('canvas_create_image', { x: 600, y: 0, width: 256, height: 256 })
  await client.close()
  const closed = once(socket, 'close')
  socket.close()
  await closed
  socket = connectACP()
  await once(socket, 'open')
  await rpc('initialize', { protocolVersion: 1 })
  client = await open('控制端重连后')
  assert.deepEqual(await readImage(nodeId), original)
  await client.close()
  socket.close()
}
run().then(() => process.exit(0), error => { console.error(error); process.exit(1) })
