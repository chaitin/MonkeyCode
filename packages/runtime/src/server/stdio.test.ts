import { test } from 'node:test'
import assert from 'node:assert/strict'
import { createServer } from 'node:http'
import { spawn } from 'node:child_process'
import { existsSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { Readable, Writable } from 'node:stream'
import * as acp from '@agentclientprotocol/sdk'
import { Runtime } from '../runtime.ts'
import { OhmyagentEngine } from '../engines/ohmyagent/engine.ts'
import { LocalConfig } from '../store/local-config.ts'
import { ConfigSync } from '../sync/config-sync.ts'
import { AgentApi } from './api.ts'
import { seal } from '../crypto.ts'
import { fileAttachment } from '../../../../apps/desktop/src/main/attachments.ts'

function catalogServer() {
  const requests: string[] = []
  const server = createServer(async (req, res) => {
    requests.push(`${req.method} ${req.url}`)
    assert.equal(req.headers.authorization, 'Bearer test-access')
    res.setHeader('content-type', 'application/json')
    if (req.url === '/api/v1/api-keys') {
      res.end(JSON.stringify({ id: 'key', api_key: 'private-gateway-key', key_prefix: 'prefix', scopes: ['model:invoke'], expires_at: null }))
      return
    }
    const kind = new URL(req.url!, 'http://fixture.invalid').pathname.split('/').at(-1)
    if (kind === 'models') {
      res.end(
        JSON.stringify({
          version: 'v1',
          model_gateway: { base_url: 'https://gateway.invalid/v1', authentication: 'api_key' },
          models: [
            {
              id: 'model-id',
              model: 'wire-id',
              display_name: 'Model',
              protocol: 'anthropic',
              ownership_type: 'user',
              user: { id: 'owner', name: 'Owner' },
              context_window_tokens: 200000,
              max_output_tokens: 8192,
              supports_vision: true,
              credit_multiplier: 1,
            },
          ],
        }),
      )
      return
    }
    if (kind && ['rules', 'skills', 'experts', 'connectors'].includes(kind)) {
      res.end(JSON.stringify({ version: 'v1', [kind]: [] }))
      return
    }
    res.statusCode = 404
    res.end('{}')
  })
  return { server, requests }
}

test('a fresh stdio runtime uses the real HTTP catalog and saves only local preferences and encrypted credentials', { timeout: 15000 }, async (t) => {
  const profile = mkdtempSync(join(tmpdir(), 'monkeyai-stdio-test-'))
  const { server, requests } = catalogServer()
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
  const address = server.address() as { port: number }
  const proc = spawn(process.execPath, [fileURLToPath(new URL('../index.ts', import.meta.url)), '--stdio', '--profile-dir', profile], {
    env: {
      ...process.env,
      MONKEYAI_SERVER_URL: `http://127.0.0.1:${address.port}`,
      MONKEYAI_USER_ID: 'owner',
      MONKEYAI_ACCESS_TOKEN: 'test-access',
      MONKEYAI_DATA_KEY: Buffer.alloc(32, 9).toString('base64'),
      MONKEYAI_OHMYAGENT_BIN: bundledEngine,
    },
    stdio: ['pipe', 'pipe', 'pipe'],
  })
  let stderr = ''
  proc.stderr.on('data', (chunk) => {
    stderr += String(chunk)
  })
  const exited = new Promise<number | null>((resolve) => proc.once('exit', resolve))
  const stream = acp.ndJsonStream(Writable.toWeb(proc.stdin), Readable.toWeb(proc.stdout))
  const connection = acp.client({ name: 'integration-test' }).connect(stream)
  t.after(async () => {
    connection.close()
    proc.stdin.end()
    proc.kill('SIGTERM')
    await exited
    await new Promise<void>((resolve, reject) => server.close((error) => (error ? reject(error) : resolve())))
    rmSync(profile, { recursive: true, force: true })
  })
  await connection.agent.request(acp.methods.agent.initialize, { protocolVersion: acp.PROTOCOL_VERSION, clientCapabilities: {} })
  const config = await connection.agent.request<any>('_monkeyai/config/sync', {})
  assert.equal(config.models.status.state, 'ok', stderr)
  assert.equal(config.models.all[0].id, 'model-id')
  assert.equal(config.models.all[0].model, 'wire-id')
  assert.equal(config.models.all[0].source, 'mine')
  assert.equal(config.models.all[0].ready, true)
  await connection.agent.request('_monkeyai/config/models/default', { id: 'model-id' })
  assert.equal(JSON.parse(readFileSync(join(profile, 'prefs.json'), 'utf8')).default_model_id, 'model-id')
  assert.equal(readFileSync(join(profile, 'credentials.enc.json'), 'utf8').includes('private-gateway-key'), false)
  assert.equal(existsSync(join(profile, 'gateway.enc.json')), false)
  assert.equal(
    readdirSync(profile).some((name) => name.endsWith('.db')),
    false,
  )
  assert.equal(requests.includes('GET /api/v1/config'), false)
  assert.equal(requests.includes('GET /api/v1/models?page=1&page_size=100'), true)
  assert.equal(stderr.includes('private-gateway-key'), false)
})

test('a stdio profile with the old gateway.enc.json keeps its gateway key in the credentials file', { timeout: 15000 }, async (t) => {
  const profile = mkdtempSync(join(tmpdir(), 'monkeyai-stdio-legacy-'))
  const dataKey = Buffer.alloc(32, 9)
  const sealed = seal(dataKey, JSON.stringify({ id: 'old-key', api_key: 'old-gateway-key', key_prefix: 'prefix', scopes: ['model:invoke'], expires_at: null }))
  writeFileSync(join(profile, 'gateway.enc.json'), JSON.stringify({ ciphertext: sealed.ciphertext.toString('base64'), nonce: sealed.nonce.toString('base64') }))
  const { server, requests } = catalogServer()
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
  const address = server.address() as { port: number }
  const proc = spawn(process.execPath, [fileURLToPath(new URL('../index.ts', import.meta.url)), '--stdio', '--profile-dir', profile], {
    env: { ...process.env, MONKEYAI_SERVER_URL: `http://127.0.0.1:${address.port}`, MONKEYAI_USER_ID: 'owner', MONKEYAI_ACCESS_TOKEN: 'test-access', MONKEYAI_DATA_KEY: dataKey.toString('base64'), MONKEYAI_OHMYAGENT_BIN: bundledEngine },
    stdio: ['pipe', 'pipe', 'pipe'],
  })
  let stderr = ''
  proc.stderr.on('data', (chunk) => { stderr += String(chunk) })
  const exited = new Promise<number | null>((resolve) => proc.once('exit', resolve))
  const connection = acp.client({ name: 'integration-test' }).connect(acp.ndJsonStream(Writable.toWeb(proc.stdin), Readable.toWeb(proc.stdout)))
  t.after(async () => {
    connection.close()
    proc.stdin.end()
    proc.kill('SIGTERM')
    await exited
    await new Promise<void>((resolve, reject) => server.close((error) => (error ? reject(error) : resolve())))
    rmSync(profile, { recursive: true, force: true })
  })
  await connection.agent.request(acp.methods.agent.initialize, { protocolVersion: acp.PROTOCOL_VERSION, clientCapabilities: {} })
  const config = await connection.agent.request<any>('_monkeyai/config/sync', {})
  assert.equal(config.models.status.state, 'ok', stderr)
  assert.equal(requests.some((request) => request.startsWith('POST /api/v1/api-keys')), false, 'the old key is reused, not replaced')
  assert.equal(existsSync(join(profile, 'gateway.enc.json')), false)
  assert.equal(readFileSync(join(profile, 'credentials.enc.json'), 'utf8').includes('old-gateway-key'), false)
  assert.equal(stderr.includes('old-gateway-key'), false)
})

const platform = ({ darwin: 'mac', win32: 'win', linux: 'linux' } as Record<string, string>)[process.platform] ?? process.platform
const bundledEngine = fileURLToPath(
  new URL(`../../../../apps/desktop/resources/bin/${platform}-${process.arch}/ohmyagent${process.platform === 'win32' ? '.exe' : ''}`, import.meta.url),
)
if (process.env.MONKEYAI_REQUIRE_ENGINE === '1' && !existsSync(bundledEngine)) throw new Error('Bundled engine is required for integration tests')

test('picked files reach the bundled engine as paths, and images use its native image processing', { timeout: 30000, skip: !existsSync(bundledEngine) }, async (t) => {
  const profile = mkdtempSync(join(tmpdir(), 'monkeyai-file-integration-'))
  const file = join(profile, '会议 notes #100%.md')
  const marker = 'attachment-roundtrip-7f821 这是附件里的内容'
  writeFileSync(file, marker)
  const selection = fileAttachment(file)
  const modelRequests: any[] = []
  let baseUrl = ''
  const server = createServer(async (req, res) => {
    if (req.url === '/v1/chat/completions') {
      let body = ''
      for await (const chunk of req) body += chunk
      const request = JSON.parse(body)
      modelRequests.push(request)
      res.setHeader('content-type', 'text/event-stream')
      const ref = JSON.stringify(request.messages).match(/\[文件\] (\.monkeyai\/uploads\/[^\\\s]+)/)?.[1]
      if (ref && !request.messages.some((message: any) => message.role === 'tool')) {
        res.write('data: ' + JSON.stringify({id:'read-request',object:'chat.completion.chunk',choices:[{index:0,delta:{role:'assistant',tool_calls:[{index:0,id:'read-attachment',type:'function',function:{name:'Read',arguments:JSON.stringify({file_path:ref})}}]},finish_reason:null}]}) + '\n\n')
        res.write('data: ' + JSON.stringify({id:'read-request',object:'chat.completion.chunk',choices:[{index:0,delta:{},finish_reason:'tool_calls'}]}) + '\n\n')
        res.end('data: [DONE]\n\n')
        return
      }
      for (const message of [
        { id: 'response', object: 'chat.completion.chunk', choices: [{ index: 0, delta: { role: 'assistant', content: 'Attachment received.' }, finish_reason: null }] },
        {
          id: 'response',
          object: 'chat.completion.chunk',
          choices: [{ index: 0, delta: {}, finish_reason: 'stop' }],
          usage: { prompt_tokens: 50, completion_tokens: 4, total_tokens: 54 },
        },
      ])
        res.write('data: ' + JSON.stringify(message) + '\n\n')
      res.end('data: [DONE]\n\n')
      return
    }
    res.setHeader('content-type', 'application/json')
    res.end(
      JSON.stringify({
        version: 'v1',
        model_gateway: { base_url: baseUrl + '/v1', authentication: 'api_key' },
        models: [
          {
            id: 'test-model',
            model: 'attachment-test',
            display_name: 'Attachment test',
            protocol: 'openai_chat_completions',
            ownership_type: 'system',
            user: { id: '', name: 'Owner' },
            context_window_tokens: 32000,
            max_output_tokens: 1000,
            supports_vision: true,
            credit_multiplier: 1,
          },
        ],
      }),
    )
  })
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
  baseUrl = `http://127.0.0.1:${(server.address() as { port: number }).port}`
  const engine = new OhmyagentEngine({ bin: bundledEngine, profileDir: profile })
  const config = new ConfigSync({
    api: new AgentApi(baseUrl, async () => 'fake-token'),
    userId: 'test',
    deviceName: 'test',
    keys: { get: () => ({ id: 'key', api_key: 'fake-key', key_prefix: 'fake', scopes: [], expires_at: null }), set: async () => {} },
  })
  const runtime = new Runtime({ engine, profileDir: profile, local: new LocalConfig(profile, Buffer.alloc(32)), configSync: config })
  const connection = acp.client({ name: 'attachment-test' }).connect(runtime.app)
  t.after(async () => {
    connection.close()
    await runtime.shutdown()
    server.closeAllConnections()
    await new Promise<void>((resolve) => server.close(() => resolve()))
    rmSync(profile, { recursive: true, force: true })
  })
  await config.refresh()
  const created = await connection.agent.request(acp.methods.agent.session.new, { cwd: profile, mcpServers: [], _meta: { model: 'test-model' } })
  await connection.agent.request(acp.methods.agent.session.prompt, {
    sessionId: created.sessionId,
    prompt: [
      { type: 'text', text: 'Read the attached file.' },
      { type: 'resource_link', name: selection.name, uri: selection.uri },
    ],
  })
  assert.ok(JSON.stringify(modelRequests[0].messages).includes('[文件] .monkeyai/uploads/'))
  assert.ok(!JSON.stringify(modelRequests[0].messages).includes(marker), 'file contents are not expanded into the prompt')
  const toolMessages = modelRequests.flatMap((request) => request.messages.filter((message: any) => message.role === 'tool'))
  assert.ok(JSON.stringify(toolMessages).includes(marker), 'the engine Read tool can read the copied attachment')

  const imageName = '【哲风壁纸】望着天空-章若楠 #1.jpg'
  const image = join(profile, imageName)
  // PNG magic under a .jpg name also checks that the engine detects the actual format.
  const png = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAIAAACQd1PeAAAADElEQVR4nGP4z8AAAAMBAQDJ/pLvAAAAAElFTkSuQmCC', 'base64')
  writeFileSync(image, png)
  const imageSelection = fileAttachment(image)
  const beforeImage = modelRequests.length
  await connection.agent.request(acp.methods.agent.session.prompt, {
    sessionId: created.sessionId,
    prompt: [{ type: 'text', text: 'Describe this image.' }, { type: 'resource_link', name: imageSelection.name, uri: imageSelection.uri }],
  })
  const imageBlocks = modelRequests.slice(beforeImage).flatMap((request) => request.messages.flatMap((message: any) => Array.isArray(message.content) ? message.content : []))
  assert.ok(imageBlocks.some((block: any) => block.type === 'image_url' && block.image_url.url.startsWith('data:image/png;base64,')), 'the model receives image data through the engine image pipeline')
  const history = await connection.agent.request<any>('_monkeyai/session/messages', { sessionId: created.sessionId })
  const files = history.messages.flatMap((message: any) => message.parts.filter((part: any) => part.type === 'file'))
  assert.deepEqual(files.map((file: any) => file.name), [selection.name, imageName])
})
