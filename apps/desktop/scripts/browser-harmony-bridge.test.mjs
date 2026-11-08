/**
 * [INPUT]: 依赖鸿蒙桥接、短路径临时目录和帧协议；Unix socket 验收仅在非 Windows 主机运行。
 * [OUTPUT]: 验证 hello 校验、欢迎帧和请求归属，不连接真机浏览器。
 * [POS]: HarmonyBrowserBridge 的传输验收。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { once } from 'node:events'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { endianness, tmpdir } from 'node:os'
import { join } from 'node:path'
import { connect } from 'node:net'
import { BROWSER_PROTOCOL_VERSION, BrowserMessageReader, browserMessageFrames } from '@monkeyai/protocol/browser'
import { exportHarmonyExtension, HarmonyBrowserBridge, HUAWEI_EXTENSION_ROOT, isHuaweiExtensionDirectory, isPrivateExtensionPath, isPublicDirectoryRoot, isPublicExtensionPath, publishHarmonyExtension, readHarmonyExtensionLocation, writeHarmonyExtensionLocation } from '../src/main/browser/harmony-bridge.ts'

function frame(text) {
  const value = Buffer.from(text), header = Buffer.alloc(4)
  if (endianness() === 'LE') header.writeUInt32LE(value.length)
  else header.writeUInt32BE(value.length)
  return Buffer.concat([header, value])
}

test('harmony bridge accepts the extension origin and returns welcome', { skip: process.platform === 'win32' ? '鸿蒙桥接使用 Unix socket，Windows 使用原生桥接' : false }, async t => {
  // macOS 的临时根目录较长，短前缀为 Unix socket 路径保留空间。
  const directory = mkdtempSync(join(tmpdir(), 'mb-'))
  t.after(() => rmSync(directory, { recursive: true, force: true }))
  const origin = 'chrome-extension://libpbmcohgkicjmbieofcjgkkgpdgfje/'
  const bridge = new HarmonyBrowserBridge(join(directory, 'browser-host'), origin)
  await bridge.start()
  const info = JSON.parse(readFileSync(join(directory, 'browser-host', 'bridge.json'), 'utf8'))
  const socket = connect(info.socket)
  const reader = new BrowserMessageReader()
  let buffer = Buffer.alloc(0)
  const received = []
  socket.on('data', chunk => {
    buffer = Buffer.concat([buffer, chunk])
    while (buffer.length >= 4) {
      const length = endianness() === 'LE' ? buffer.readUInt32LE() : buffer.readUInt32BE()
      if (buffer.length < length + 4) break
      const message = reader.read(JSON.parse(buffer.subarray(4, length + 4).toString('utf8')))
      buffer = buffer.subarray(length + 4)
      if (message) received.push(message)
    }
  })
  try {
    await once(socket, 'connect')
    const connected = once(bridge, 'connected')
    socket.write(frame(JSON.stringify({ type: 'hello', token: info.token, origin })))
    const [connectionId] = await connected
    const hello = once(bridge, 'event')
    socket.write(frame(JSON.stringify({ type: 'event', event: { kind: 'hello', protocol: BROWSER_PROTOCOL_VERSION, installationId: 'harmony-test', browser: 'Haitai', version: '1' } })))
    const [sender, event] = await hello
    assert.equal(sender, connectionId)
    assert.equal(event.installationId, 'harmony-test')
    bridge.welcome(connectionId, undefined, { locale: 'zh-CN' })
    const pending = bridge.request(connectionId, { kind: 'pause', grantId: 'grant' })
    await new Promise(resolve => {
      const check = () => received.some(item => item.type === 'request') ? resolve(undefined) : socket.once('data', check)
      check()
    })
    assert.equal(received[0]?.type, 'welcome')
    assert.equal(received[0].locale, 'zh-CN')
    const request = received.find(item => item.type === 'request')
    assert.ok(request)
    socket.write(frame(JSON.stringify({ type: 'response', id: request.id, result: { paused: true } })))
    assert.deepEqual(await pending, { paused: true })
  } finally {
    socket.destroy()
    await bridge.stop()
  }
})

test('publishHarmonyExtension rewrites the desktop host name to the bundle name', () => {
  const directory = mkdtempSync(join(tmpdir(), 'monkeyai-harmony-ext-'))
  const source = join(directory, 'src'), target = join(directory, 'out')
  mkdirSync(source)
  writeFileSync(join(source, 'manifest.json'), '{}\n')
  writeFileSync(join(source, 'worker.js'), 'connect("com.chaitin.monkeyai.browser")\n')
  try {
    publishHarmonyExtension(source, target, '1')
    assert.match(readFileSync(join(target, 'worker.js'), 'utf8'), /connect\("com\.chaitin\.monkeyai"\)/)
    publishHarmonyExtension(source, target, '1')
    assert.match(readFileSync(join(target, 'worker.js'), 'utf8'), /connect\("com\.chaitin\.monkeyai"\)/)
  } finally { rmSync(directory, { recursive: true, force: true }) }
})

test('exportHarmonyExtension refuses a folder that already has other files and app data', () => {
  const directory = mkdtempSync(join(tmpdir(), 'monkeyai-harmony-export-'))
  const source = join(directory, 'src'), empty = join(directory, 'empty'), occupied = join(directory, 'occupied')
  mkdirSync(source); mkdirSync(empty); mkdirSync(occupied)
  writeFileSync(join(source, 'manifest.json'), '{}\n')
  writeFileSync(join(occupied, 'notes.txt'), 'keep\n')
  try {
    assert.throws(() => exportHarmonyExtension(source, occupied, '1'), /extension_directory_not_empty/)
    assert.equal(existsSync(join(occupied, 'notes.txt')), true)
    exportHarmonyExtension(source, empty, '1')
    assert.equal(existsSync(join(empty, 'manifest.json')), true)
    exportHarmonyExtension(source, empty, '2')
    assert.equal(readFileSync(join(empty, '.harmony-host'), 'utf8'), '2')
    assert.equal(isPrivateExtensionPath(join(directory, 'data', 'browser-extension'), join(directory, 'data')), true)
    assert.equal(isPrivateExtensionPath('/data/app/el2/100/base/files', join(directory, 'data')), true)
    assert.equal(isPrivateExtensionPath(join(directory, 'Documents', 'extension'), join(directory, 'data')), false)
    assert.equal(isPublicExtensionPath('/storage/Users/currentUser/Download/extension', join(directory, 'data')), true)
    assert.equal(isPublicExtensionPath('/data/app/el2/100/base/files', join(directory, 'data')), false)
    assert.equal(isPublicExtensionPath(join(directory, 'Documents', 'extension'), join(directory, 'data')), false)
    assert.equal(isPublicDirectoryRoot('/storage/Users/currentUser/Download'), true)
    assert.equal(isPublicDirectoryRoot('/storage/Users/currentUser/Download/extension'), false)
    assert.equal(isHuaweiExtensionDirectory(HUAWEI_EXTENSION_ROOT), false)
    assert.equal(isHuaweiExtensionDirectory(join(HUAWEI_EXTENSION_ROOT, 'monkeyai')), true)
    assert.equal(isHuaweiExtensionDirectory(join(HUAWEI_EXTENSION_ROOT, 'monkeyai', 'nested')), false)
    assert.throws(() => exportHarmonyExtension(source, '/storage/Users/currentUser/Download', '1'), /extension_directory_root/)
    assert.throws(() => exportHarmonyExtension(source, HUAWEI_EXTENSION_ROOT, '1', 'huawei'), /extension_directory_huawei/)
    assert.throws(() => exportHarmonyExtension(source, join(HUAWEI_EXTENSION_ROOT, 'monkeyai', 'nested'), '1', 'huawei'), /extension_directory_huawei/)
    writeHarmonyExtensionLocation(directory, empty)
    assert.equal(readHarmonyExtensionLocation(directory), empty)
    writeFileSync(join(empty, 'stale.js'), 'old\n')
    writeFileSync(join(source, 'added.js'), 'new\n')
    const before = statSync(empty).ino
    publishHarmonyExtension(source, empty, '3')
    assert.equal(statSync(empty).ino, before, 'must replace files inside the chosen folder, not delete the folder')
    assert.equal(existsSync(join(empty, 'stale.js')), false)
    assert.equal(readFileSync(join(empty, 'added.js'), 'utf8'), 'new\n')
    assert.equal(readFileSync(join(empty, '.harmony-host'), 'utf8'), '3')
  } finally { rmSync(directory, { recursive: true, force: true }) }
})
