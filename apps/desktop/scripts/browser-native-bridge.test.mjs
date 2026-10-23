/**
 * [INPUT]: 依赖原生桥接、已构建 helper 与隔离的临时端点。
 * [OUTPUT]: 验证真实进程的连接、Unicode 分块、请求归属和退出回收。
 * [POS]: Desktop 与 Native Messaging 的传输验收，不连接用户浏览器。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { once } from 'node:events'
import { spawn } from 'node:child_process'
import { chmodSync, copyFileSync, existsSync, mkdtempSync, rmSync } from 'node:fs'
import { endianness, tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { randomUUID } from 'node:crypto'
import { NativeBrowserBridge } from '../src/main/browser/native-bridge.ts'
import { browserExtensionId } from '../src/main/browser/native-registration.ts'
import { BROWSER_PROTOCOL_VERSION, BrowserMessageReader, browserMessageFrames } from '@monkeyai/protocol/browser'

const platform = { darwin: 'mac', win32: 'win', linux: 'linux' }[process.platform]
const binary = fileURLToPath(new URL(`../resources/bin/${platform}-${process.arch}/monkeyai-browser-host${process.platform === 'win32' ? '.exe' : ''}`, import.meta.url))

test('real native host connects, frames large results, scopes responses and shuts down on desktop exit', { timeout: 15000 }, async t => {
  if (!existsSync(binary)) {
    assert.notEqual(process.env.MONKEYAI_REQUIRE_BROWSER, '1', 'build the browser helper before running required native tests')
    t.skip('run pnpm browser:prepare to build the native helper'); return
  }
  const directory = mkdtempSync(join(tmpdir(), 'monkeyai-native-test-'))
  const helper = join(directory, 'monkeyai-browser-host-test-' + randomUUID().slice(0, 8) + (process.platform === 'win32' ? '.exe' : ''))
  copyFileSync(binary, helper); chmodSync(helper, 0o700)
  const bridge = new NativeBrowserBridge(helper)
  await bridge.start()
  const extensionId = browserExtensionId(fileURLToPath(new URL('../../browser-extension', import.meta.url)))
  const client = spawn(helper, [`chrome-extension://${extensionId}/`], { stdio: ['pipe', 'pipe', 'pipe'] })
  t.after(async () => { await bridge.stop(); client.kill(); rmSync(directory, { recursive: true, force: true }) })
  let buffer = Buffer.alloc(0)
  const reader = new BrowserMessageReader(), received = []
  const write = message => {
    for (const frame of browserMessageFrames(message, randomUUID())) {
      const value = Buffer.from(frame), header = Buffer.alloc(4)
      if (endianness() === 'LE') header.writeUInt32LE(value.length)
      else header.writeUInt32BE(value.length)
      client.stdin.write(Buffer.concat([header, value]))
    }
  }
  client.stderr.on('data', () => {})
  client.stdout.on('data', chunk => {
    buffer = Buffer.concat([buffer, chunk])
    while (buffer.length >= 4) {
      const length = endianness() === 'LE' ? buffer.readUInt32LE() : buffer.readUInt32BE()
      if (buffer.length < length + 4) break
      const message = reader.read(JSON.parse(buffer.subarray(4, length + 4)))
      buffer = buffer.subarray(length + 4)
      if (!message) continue
      received.push(message)
      if (message.type === 'request') write({ type: 'response', id: message.id, result: { data: '中文😀'.repeat(80_000) } })
    }
  })
  const connected = once(bridge, 'connected')
  const [connectionId] = await connected
  const hello = once(bridge, 'event')
  write({ type: 'event', event: { kind: 'hello', protocol: BROWSER_PROTOCOL_VERSION, installationId: 'native-test', browser: 'Fixture', version: '1' } })
  const [sender, event] = await hello
  assert.equal(sender, connectionId); assert.equal(event.installationId, 'native-test')
  bridge.welcome(connectionId)
  const result = await bridge.request(connectionId, { kind: 'pause', grantId: 'grant' })
  assert.equal(result.data, '中文😀'.repeat(80_000))
  assert.equal(received[0].type, 'welcome')
  await assert.rejects(bridge.request('wrong-connection', { kind: 'pause', grantId: 'grant' }), /browser_disconnected/)
  const exited = once(client, 'exit')
  await bridge.stop()
  await exited
})
