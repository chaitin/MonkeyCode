/**
 * [INPUT]: 依赖本仓 Go 测试二进制、回环 TLS 和调用方提供的测试授权。
 * [OUTPUT]: 提供中转替身启动、认证请求、故障控制和完整子进程回收。
 * [POS]: TypeScript 契约程序的 Go 中转进程边界，不实现另一套 yamux。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
import { spawn, type ChildProcess } from 'node:child_process'
import { randomBytes, randomUUID } from 'node:crypto'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { request } from 'node:https'

export interface RelayGrant { token: string; grant_id: string; user_id: string; scopes: string[] }
export interface RelayFixture {
  url: string
  certificate: string
  serverId: string
  request(method: string, path: string, token: string, body?: unknown): Promise<{ status: number; body: unknown }>
  control(body: unknown): Promise<void>
  close(): Promise<void>
}
const runtime = fileURLToPath(new URL('../../../apps/runtime/', import.meta.url))

function completion(child: ChildProcess): Promise<number | null> {
  return new Promise((resolve, reject) => { child.once('error', reject); child.once('exit', resolve) })
}

export async function startRelayFixture(grants: RelayGrant[]): Promise<RelayFixture> {
  const root = await mkdtemp(join(tmpdir(), 'monkeyai-relay-fixture-'))
  const executable = join(root, 'relay-fixture' + (process.platform === 'win32' ? '.exe' : ''))
  let child: ChildProcess | undefined
  let exited: Promise<number | null> | undefined
  try {
    const build = spawn('go', ['build', '-o', executable, './cmd/relay-fixture'], { cwd: runtime, stdio: ['ignore', 'ignore', 'pipe'] })
    let buildError = ''
    build.stderr.on('data', data => { buildError = (buildError + String(data)).slice(-8192) })
    const buildTimeout = setTimeout(() => build.kill('SIGKILL'), 60_000)
    try { if (await completion(build) !== 0) throw new Error('relay fixture build failed: ' + buildError) }
    finally { clearTimeout(buildTimeout) }
    const serverId = randomUUID(), adminToken = randomBytes(32).toString('base64url')
    const proc = child = spawn(executable, [], { stdio: ['pipe', 'pipe', 'pipe'] })
    exited = completion(proc)
    let stderr = ''
    proc.stderr.on('data', data => { stderr = (stderr + String(data)).slice(-8192) })
    const ready = await new Promise<{ url: string; certificate: string }>((resolve, reject) => {
      let buffer = ''
      const timeout = setTimeout(() => finish(new Error('relay fixture did not become ready')), 10_000)
      const finish = (error?: Error, value?: { url: string; certificate: string }) => {
        clearTimeout(timeout); proc.stdout.off('data', onData)
        if (error) reject(error); else resolve(value!)
      }
      const onData = (data: Buffer) => {
        buffer += data.toString('utf8')
        if (buffer.length > 64 * 1024) { finish(new Error('relay fixture ready message exceeds limit')); return }
        const end = buffer.indexOf('\n'); if (end < 0) return
        try {
          const value = JSON.parse(buffer.slice(0, end)) as { event?: string; url?: string; certificate?: string }
          if (value.event !== 'ready' || typeof value.url !== 'string' || !/^https:\/\/127\.0\.0\.1:\d+$/.test(value.url) || typeof value.certificate !== 'string') throw new Error('invalid relay fixture ready')
          finish(undefined, { url: value.url, certificate: value.certificate })
        } catch (error) { finish(error instanceof Error ? error : new Error(String(error))) }
      }
      proc.stdout.on('data', onData)
      void exited!.then(() => finish(new Error('relay fixture exited before ready: ' + stderr)), error => finish(error))
      // stdin 保持打开，关闭它才是正常退出信号。
      proc.stdin.write(JSON.stringify({ server_id: serverId, admin_token: adminToken, grants }) + '\n')
    })
    const invoke: RelayFixture['request'] = (method, path, token, body) => new Promise((resolve, reject) => {
      if (!path.startsWith('/') || path.startsWith('//')) { reject(new Error('invalid fixture path')); return }
      const data = body === undefined ? undefined : JSON.stringify(body)
      const req = request(ready.url + path, { method, ca: ready.certificate, headers: { Authorization: 'Bearer ' + token, ...(data === undefined ? {} : { 'Content-Type': 'application/json', 'Content-Length': Buffer.byteLength(data) }) }, timeout: 5_000 }, response => {
        let body = ''
        response.on('data', data => { body += String(data); if (body.length > 1024 * 1024) req.destroy(new Error('fixture response too large')) })
        response.on('error', reject)
        response.on('end', () => { try { resolve({ status: response.statusCode ?? 0, body: body ? JSON.parse(body) : null }) } catch (error) { reject(error) } })
      })
      req.on('timeout', () => req.destroy(new Error('fixture request timed out')))
      req.on('error', reject)
      req.end(data)
    })
    let closing: Promise<void> | null = null
    return {
      ...ready, serverId, request: invoke,
      async control(body) { const response = await invoke('POST', '/_test/control', adminToken, body); if (response.status !== 204) throw new Error('fixture control failed: ' + JSON.stringify(response.body)) },
      close() {
        return closing ??= (async () => {
          proc.stdin.end()
          const kill = setTimeout(() => proc.kill('SIGKILL'), 5_000)
          try { await exited } finally { clearTimeout(kill); await rm(root, { recursive: true, force: true }) }
        })()
      },
    }
  } catch (error) {
    if (child && exited) { child.kill('SIGKILL'); await exited.catch(() => {}) }
    await rm(root, { recursive: true, force: true })
    throw error
  }
}
