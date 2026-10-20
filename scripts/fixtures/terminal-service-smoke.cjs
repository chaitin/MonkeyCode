/**
 * [INPUT]: 依赖实际 runtime 的 ACP/终端 WebSocket、隔离会话与 ws 构造器。
 * [OUTPUT]: 验证包内终端的能力、中文文件写入、尺寸、Ctrl+C、断开保活和结束。
 * [POS]: 安装包终端探针；只使用测试会话，不调用 Desktop/node-pty。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
const assert = require('node:assert/strict')
const { randomUUID } = require('node:crypto')
const { mkdirSync, readFileSync, writeFileSync } = require('node:fs')
const { join } = require('node:path')
const { StringDecoder } = require('node:string_decoder')

function seedTerminalSession(profile, workspace) {
  const sessionId = randomUUID(), now = new Date().toISOString()
  const metadata = join(profile, 'runtime/sessions', sessionId)
  mkdirSync(metadata, { recursive: true }); mkdirSync(workspace, { recursive: true })
  writeFileSync(join(metadata, 'meta.json'), JSON.stringify({ id: sessionId, cwd: workspace, title: '安装包终端验证', status: 'idle', mode: 'auto', createdAt: now, updatedAt: now }))
  for (const name of ['events.jsonl', 'replay.jsonl']) writeFileSync(join(metadata, name), '')
  return sessionId
}

async function connectACP(WebSocket, base, token) {
  const socket = new WebSocket(base + '/acp', ['monkeyai.v1', 'monkeyai.token.' + token])
  await new Promise((resolve, reject) => { socket.once('open', resolve); socket.once('error', reject) })
  const pending = new Map()
  let next = 0
  socket.on('message', bytes => {
    const message = JSON.parse(String(bytes)), task = pending.get(message.id)
    if (!task || message.method) return
    pending.delete(message.id); clearTimeout(task.timer)
    if (message.error) task.reject(new Error(JSON.stringify(message.error)))
    else task.resolve(message.result)
  })
  socket.on('close', () => {
    for (const task of pending.values()) { clearTimeout(task.timer); task.reject(new Error('ACP connection closed')) }
    pending.clear()
  })
  return {
    request(method, params) {
      return new Promise((resolve, reject) => {
        const id = ++next
        const timer = setTimeout(() => { pending.delete(id); reject(new Error('ACP request timeout: ' + method)) }, 10_000)
        pending.set(id, { resolve, reject, timer })
        socket.send(JSON.stringify({ jsonrpc: '2.0', id, method, params }))
      })
    },
    close: () => socket.terminate(),
  }
}

async function checkTerminal({ client, initialized, WebSocket, base, token, sessionId, workspace, platform = process.platform }) {
  const capability = initialized.agentCapabilities?._meta?.terminal
  assert.equal(capability?.version, 1, 'installed runtime must expose its own terminal')
  // 探针随安装包一起分发（Win7 验收工具包），不能 import TS 常量，只能写死；
  // scripts/terminal-vt.mjs 的 --check 会核对这里与 terminal-vt.lock.json 一致。
  assert.equal(capability.profile, 'xterm6-unicode15-v2')
  const slot = await client.request('_monkeyai/terminal/get', { sessionId })
  const identity = { sessionId, runtimeInstanceId: capability.runtimeInstanceId, terminalId: randomUUID() }
  await client.request('_monkeyai/terminal/open', { ...identity, expectedRevision: slot.slotRevision, cols: 80, rows: 24 })
  const wait = async (predicate, label) => {
    const deadline = Date.now() + 10_000
    while (!await predicate()) {
      if (Date.now() > deadline) throw new Error('Installed terminal: ' + label)
      await new Promise(resolve => setTimeout(resolve, 20))
    }
  }
  await wait(async () => (await client.request('_monkeyai/terminal/get', { sessionId })).state === 'running', 'startup')
  const sockets = [], viewId = randomUUID()
  let viewGeneration = 0
  async function attach() {
    const socket = new WebSocket(base + '/terminal', ['monkeyai.terminal.v1', 'monkeyai.token.' + token])
    sockets.push(socket)
    const decoder = new StringDecoder('utf8')
    let attached, replayed = false, text = '', size, failure, inputSeq = 0, acknowledged = 0, generation = 0
    socket.on('message', bytes => {
      const frame = JSON.parse(String(bytes))
      if (frame.type === 'attached') { attached = frame; generation = frame.controlGeneration }
      if (frame.type === 'control') generation = frame.controlGeneration
      if (frame.type === 'replay_end') replayed = true
      if (frame.type === 'output') text = (text + decoder.write(Buffer.from(frame.data, 'base64'))).slice(-1024 * 1024)
      if (frame.type === 'size') size = frame
      if (frame.type === 'input_ack') acknowledged = frame.inputSeq
      if (frame.type === 'error') failure = frame
      if (frame.type === 'heartbeat') socket.send(JSON.stringify(frame))
      if (['output', 'size', 'exit', 'replay_end'].includes(frame.type)) socket.send(JSON.stringify({ type: 'ack', seq: frame.seq }))
    })
    await new Promise((resolve, reject) => { socket.once('open', resolve); socket.once('error', reject) })
    assert.equal(socket.protocol, 'monkeyai.terminal.v1')
    socket.send(JSON.stringify({ type: 'attach', ...identity, viewId, viewGeneration: ++viewGeneration, afterSeq: 0, mode: 'control-if-free' }))
    const healthy = () => { if (failure) throw new Error('Installed terminal error: ' + JSON.stringify(failure)) }
    await wait(() => { healthy(); return attached && replayed }, 'attachment replay')
    assert.equal(attached.controller?.attachmentId, attached.attachmentId)
    return {
      async input(data) {
        const seq = ++inputSeq
        socket.send(JSON.stringify({ type: 'input', inputSeq: seq, controlGeneration: generation, data: Buffer.from(data).toString('base64') }))
        await wait(() => { healthy(); return acknowledged >= seq }, 'input receipt')
      },
      line(marker) {
        return wait(() => {
          healthy()
          return text.replace(/\x1b\[[0-?]*[ -/]*[@-~]/g, '').replace(/\r/g, '').split('\n').some(line => line.trim() === marker)
        }, 'output ' + marker)
      },
      async resize() {
        socket.send(JSON.stringify({ type: 'resize', controlGeneration: generation, cols: 100, rows: 35 }))
        await wait(() => { healthy(); return size?.cols === 100 && size?.rows === 35 }, 'resize')
      },
      async detach() { socket.close(); await wait(() => socket.readyState === WebSocket.CLOSED, 'detach') },
    }
  }
  try {
    let view = await attach()
    await view.input(platform === 'win32' ? '@echo off\rchcp 65001 >nul\recho 本地功能验证>terminal-verify.txt\recho TERMINAL_READY\r' : "printf '%s\\n' '本地功能验证' > terminal-verify.txt; echo TERMINAL_READY\r")
    await view.line('TERMINAL_READY')
    assert.equal(readFileSync(join(workspace, 'terminal-verify.txt'), 'utf8').trim(), '本地功能验证')
    await view.resize()
    await view.input(platform === 'win32' ? 'echo TERMINAL_RUNNING\rping -t 127.0.0.1 >nul\r' : 'echo TERMINAL_RUNNING; sleep 60\r')
    await view.line('TERMINAL_RUNNING')
    await new Promise(resolve => setTimeout(resolve, 250))
    await view.input('\x03')
    await view.input('echo TERMINAL_CANCELLED\r')
    await view.line('TERMINAL_CANCELLED')
    await view.detach()
    const detached = await client.request('_monkeyai/terminal/get', { sessionId })
    assert.equal(detached.state, 'running'); assert.equal(detached.terminalId, identity.terminalId)
    view = await attach()
    await view.input('echo TERMINAL_RESUMED\r')
    await view.line('TERMINAL_RESUMED')
    await client.request('_monkeyai/terminal/close', identity)
    await wait(async () => (await client.request('_monkeyai/terminal/get', { sessionId })).state === 'closed', 'process cleanup')
    return { owner: 'runtime', protocol: 1, profile: capability.profile, unicodePath: true, unicodeOutputFile: true, input: true, resize: true, interrupt: true, detachPreservesProcess: true, resume: true, close: true }
  } finally {
    for (const socket of sockets) socket.terminate()
    await client.request('_monkeyai/terminal/close', identity).catch(() => {})
  }
}

module.exports = { seedTerminalSession, connectACP, checkTerminal }
