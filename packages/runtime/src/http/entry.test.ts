import { test } from 'node:test'
import assert from 'node:assert/strict'
import { fork } from 'node:child_process'
import { mkdtempSync, readdirSync, readFileSync, rmSync, statSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import * as acp from '@agentclientprotocol/sdk'
import { runtimeAcpTarget } from '@monkeyai/protocol'
import { WebSocket } from 'ws'
import { webSocketStream } from '../acp/websocket.ts'

// 真实入口按 Electron 宿主的方式启动（parentPort 由 test-helpers/parent-port-shim.ts 在 fork 的 IPC 上模拟）：
// init 给出页面来源，ready 交回本机 HTTP 面；页面来源能连，别的来源不能；宿主断开后先断开页面再退出。

test('the runtime entry hands its HTTP surface to the host only and admits only the page origin', { timeout: 30_000 }, async (t) => {
  const profile = mkdtempSync(join(tmpdir(), 'monkeyai-entry-'))
  t.after(() => rmSync(profile, { recursive: true, force: true }))
  const proc = fork(fileURLToPath(new URL('../index.ts', import.meta.url)), ['--profile-dir', profile], {
    execArgv: ['--import', fileURLToPath(new URL('../test-helpers/parent-port-shim.ts', import.meta.url))],
    stdio: ['ignore', 'pipe', 'pipe', 'ipc'],
  })
  let logs = ''
  proc.stdout!.on('data', (chunk) => (logs += chunk))
  proc.stderr!.on('data', (chunk) => (logs += chunk))
  const exited = new Promise<number | null>((resolve) => proc.once('exit', resolve))
  t.after(() => proc.kill('SIGKILL'))
  const ready = new Promise<{ http?: { port: number; token: string } }>((resolve) =>
    proc.on('message', (message: { type?: string; http?: { port: number; token: string } }) => message.type === 'ready' && resolve(message)),
  )
  proc.send({ type: 'init', serverUrl: null, userId: '', deviceName: 'test', dataKey: Buffer.alloc(32, 7).toString('base64'), gatewayKey: null, clientVersion: 'test', platform: 'desktop', webOrigin: 'app://monkeyai' })
  const { http } = await ready
  assert.ok(http && Number.isInteger(http.port) && http.token.length === 43)
  const target = runtimeAcpTarget({ httpBase: `http://127.0.0.1:${http.port}`, token: http.token })

  const foreign = new WebSocket(target.url, target.protocols, { origin: 'https://evil.example' })
  foreign.on('error', () => {})
  const refused = await new Promise((resolve) =>
    foreign.once('unexpected-response', (_request, response) => {
      response.resume()
      foreign.terminate()
      resolve(response.statusCode)
    }),
  )
  assert.equal(refused, 403)

  const socket = new WebSocket(target.url, target.protocols, { origin: 'app://monkeyai' })
  await new Promise((resolve, reject) => socket.once('open', resolve).once('error', reject))
  const page = acp.client({ name: 'page' }).connect(webSocketStream(socket))
  const info = await page.agent.request(acp.methods.agent.initialize, { protocolVersion: acp.PROTOCOL_VERSION, clientCapabilities: {} })
  assert.equal(info.agentInfo?.name, 'monkeyai-runtime')

  // 宿主没了：runtime 先断开页面，再收尾退出
  proc.disconnect()
  await page.closed
  assert.equal(await exited, 0)
  assert.match(logs, new RegExp(`http listening on 127\\.0\\.0\\.1:${http.port}`))
  assert.match(logs, /acp connection opened \(websocket\)/)
  assert.equal(logs.includes(http.token), false, 'the token never reaches the logs')
  // 引擎执行的命令以同一用户身份运行，token 不能落在它读得到的任何文件里
  const files = readdirSync(profile, { recursive: true, encoding: 'utf8' }).map((name) => join(profile, name)).filter((file) => statSync(file).isFile())
  assert.ok(files.every((file) => !readFileSync(file, 'utf8').includes(http.token)), 'the token is never written to disk')
})
