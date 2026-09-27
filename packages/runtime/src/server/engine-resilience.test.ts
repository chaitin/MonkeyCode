import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { OhmyagentEngine } from '../engines/ohmyagent/engine.ts'
import { EngineTimeoutError, NdjsonRpc, type LateReply } from '../engines/ohmyagent/rpc.ts'

// 引擎子进程不听话时（断管、假死、启动卡住），运行时进程自己不能倒。

function script(root: string, name: string, body: string): string {
  const file = join(root, name)
  writeFileSync(file, `import { createInterface } from 'node:readline'\nconst send = value => process.stdout.write(JSON.stringify(value) + '\\n')\n${body}\n`)
  return file
}

async function until(check: () => boolean, what: string, ms = 3000): Promise<void> {
  const deadline = Date.now() + ms
  while (!check()) {
    if (Date.now() > deadline) throw new Error('timed out waiting for ' + what)
    await new Promise((resolve) => setTimeout(resolve, 10))
  }
}

test('a broken engine stdin rejects in-flight calls instead of crashing the runtime process', { timeout: 10000 }, async (t) => {
  const root = mkdtempSync(join(tmpdir(), 'monkeyai-rpc-epipe-'))
  t.after(() => rmSync(root, { recursive: true, force: true }))
  // libuv 不会替 process.stdin.destroy() 关闭 fd 0；直接关掉读端，父进程的写入才会 EPIPE
  const bin = script(root, 'engine.mjs', `
import { closeSync } from 'node:fs'
closeSync(0)
send({ jsonrpc: '2.0', method: 'stdin/closed', params: {} })
setInterval(() => {}, 1000)
`)
  const rpc = new NdjsonRpc({ bin: process.execPath, args: [bin], env: process.env })
  const exited = new Promise<number | null>((resolve) => rpc.once('exit', resolve))
  t.after(() => rpc.kill())
  let closed = false
  rpc.on('notification', (method: string) => {
    if (method === 'stdin/closed') closed = true
  })
  await until(() => closed, 'the engine to drop its stdin')
  // 引擎还活着但读端已关：写入会以 EPIPE 失败，或者流已被标记不可写
  await assert.rejects(rpc.call('ping', {}, undefined, { timeoutMs: 2000 }))
  await assert.rejects(rpc.call('ping'))
  await exited
})

test('calls time out individually, late replies are ignored and the channel keeps working', { timeout: 10000 }, async (t) => {
  const root = mkdtempSync(join(tmpdir(), 'monkeyai-rpc-timeout-'))
  t.after(() => rmSync(root, { recursive: true, force: true }))
  const bin = script(root, 'engine.mjs', `
createInterface({ input: process.stdin }).on('line', line => {
  const r = JSON.parse(line)
  if (r.method === 'slow') { setTimeout(() => send({ jsonrpc: '2.0', id: r.id, result: 'late' }), 250); return }
  send({ jsonrpc: '2.0', id: r.id, result: { echo: r.method } })
}).on('close', () => process.exit(0))
`)
  const rpc = new NdjsonRpc({ bin: process.execPath, args: [bin], env: process.env })
  t.after(() => rpc.kill())
  await assert.rejects(rpc.call('slow', {}, undefined, { timeoutMs: 50 }), (error: unknown) => error instanceof EngineTimeoutError && error.method === 'slow')
  await new Promise((resolve) => setTimeout(resolve, 350))
  assert.deepEqual(await rpc.call('ping', {}, undefined, { timeoutMs: 2000 }), { echo: 'ping' })
  assert.deepEqual(await rpc.call('untimed'), { echo: 'untimed' })
  rpc.close()
})

test('a caller that asks for late replies still gets them after its own timeout, and an error once the engine is gone', { timeout: 10000 }, async (t) => {
  const root = mkdtempSync(join(tmpdir(), 'monkeyai-rpc-late-'))
  t.after(() => rmSync(root, { recursive: true, force: true }))
  const bin = script(root, 'engine.mjs', `
createInterface({ input: process.stdin }).on('line', line => {
  const r = JSON.parse(line)
  if (r.method === 'never') return
  if (r.method === 'slow') { setTimeout(() => send({ jsonrpc: '2.0', id: r.id, result: 'late' }), 250); return }
  send({ jsonrpc: '2.0', id: r.id, result: { echo: r.method } })
}).on('close', () => process.exit(0))
`)
  const rpc = new NdjsonRpc({ bin: process.execPath, args: [bin], env: process.env })
  t.after(() => rpc.kill())
  const late: LateReply[] = []
  await assert.rejects(rpc.call('slow', {}, undefined, { timeoutMs: 50, onLate: (reply) => late.push(reply) }), (error: unknown) => error instanceof EngineTimeoutError)
  await until(() => late.length === 1, 'the late reply')
  assert.equal(late[0].result, 'late')
  await assert.rejects(rpc.call('never', {}, undefined, { timeoutMs: 50, onLate: (reply) => late.push(reply) }), (error: unknown) => error instanceof EngineTimeoutError)
  assert.equal(late.length, 1, 'nothing arrives for a request the engine never answers')
  rpc.close()
  await until(() => late.length === 2, 'the exit to settle the abandoned request')
  assert.match(late[1].error!.message, /engine exited/)
})

test('an engine that never becomes ready is killed instead of being orphaned by the next start', { timeout: 10000 }, async (t) => {
  const root = mkdtempSync(join(tmpdir(), 'monkeyai-engine-ready-'))
  t.after(() => rmSync(root, { recursive: true, force: true }))
  const bin = script(root, 'engine.mjs', `
console.error('pid:' + process.pid)
setInterval(() => {}, 1000)
`)
  const engine = new OhmyagentEngine({ bin: process.execPath, args: [bin], profileDir: root, readyTimeoutMs: 200 })
  let pid = 0
  engine.on('log', (line) => {
    if (line.startsWith('pid:')) pid = Number(line.slice(4))
  })
  await assert.rejects(engine.start(), /engine ready timeout/)
  await until(() => pid > 0, 'the engine pid')
  await until(() => {
    try {
      process.kill(pid, 0)
      return false
    } catch {
      return true
    }
  }, 'the stuck engine process to be gone')
  await engine.stop()
})

test('the engine child does not inherit the runtime credentials from the environment', { timeout: 10000 }, async (t) => {
  const root = mkdtempSync(join(tmpdir(), 'monkeyai-engine-env-'))
  const previous = { key: process.env.MONKEYAI_DATA_KEY, token: process.env.MONKEYAI_ACCESS_TOKEN, media: process.env.MONKEYAI_MEDIA_API_KEY }
  process.env.MONKEYAI_DATA_KEY = 'secret-data-key'
  process.env.MONKEYAI_ACCESS_TOKEN = 'secret-access-token'
  process.env.MONKEYAI_MEDIA_API_KEY = 'secret-media-key'
  t.after(() => {
    if (previous.key === undefined) delete process.env.MONKEYAI_DATA_KEY
    else process.env.MONKEYAI_DATA_KEY = previous.key
    if (previous.token === undefined) delete process.env.MONKEYAI_ACCESS_TOKEN
    else process.env.MONKEYAI_ACCESS_TOKEN = previous.token
    if (previous.media === undefined) delete process.env.MONKEYAI_MEDIA_API_KEY
    else process.env.MONKEYAI_MEDIA_API_KEY = previous.media
    rmSync(root, { recursive: true, force: true })
  })
  const bin = script(root, 'engine.mjs', `
const leaked = Object.keys(process.env).filter(name => name === 'MONKEYAI_DATA_KEY' || name === 'MONKEYAI_ACCESS_TOKEN' || name === 'MONKEYAI_MEDIA_API_KEY')
send({ jsonrpc: '2.0', method: 'system/ready', params: { version: 'test', protocolVersion: '1', capabilities: leaked.length ? leaked : ['clean'] } })
createInterface({ input: process.stdin }).on('close', () => process.exit(0))
`)
  const engine = new OhmyagentEngine({ bin: process.execPath, args: [bin], profileDir: root })
  t.after(() => engine.stop())
  const info = await engine.start()
  assert.deepEqual(info.capabilities, ['clean'])
})
