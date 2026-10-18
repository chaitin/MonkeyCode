/**
 * [INPUT]: 从 stdin 读取隔离服务端与测试授权；依赖当前 runtime、客户端及满载故障探针。
 * [OUTPUT]: 验证正式中转的终端行为，以及满额连续重连和撤销后配额回收。
 * [POS]: 跨仓验收入口；只写独立临时 profile，不访问用户安装或账号。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
import assert from 'node:assert/strict'
import { createInterface } from 'node:readline'
import { spawn } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import { mkdir, mkdtemp, readFile, rm, stat, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { launchRuntime, type RuntimeProcess } from '../../../../packages/contract/src/launch.ts'
import { terminalCapacityProbe } from './terminal-capacity.integration.ts'

const input = createInterface({ input: process.stdin, crlfDelay: Infinity })
const line = await new Promise<string>((resolve, reject) => { input.once('line', resolve); input.once('close', () => reject(new Error('missing test configuration'))) })
input.close()
const config = JSON.parse(line) as { serverUrl: string; serverId: string; userId: string; accessToken: string }
const root = await mkdtemp(join(tmpdir(), 'monkeyai-terminal-backend-'))
const sessionId = randomUUID(), machineId = randomUUID(), marker = 'terminal-' + randomUUID()
const extraSessionId = randomUUID()
const workspace = join(root, 'workspace'), metadata = join(root, 'profile', 'runtime', 'sessions', sessionId)
let runtime: RuntimeProcess | undefined
try {
  await mkdir(workspace, { recursive: true }); await mkdir(metadata, { recursive: true })
  const now = new Date().toISOString()
  await writeFile(join(metadata, 'meta.json'), JSON.stringify({ id: sessionId, cwd: workspace, title: '既有执行端会话', mode: 'auto', status: 'idle', createdAt: now, updatedAt: now }))
  for (const name of ['events.jsonl', 'replay.jsonl']) await writeFile(join(metadata, name), '')
  const extraMetadata = join(root, 'profile', 'runtime', 'sessions', extraSessionId)
  await mkdir(extraMetadata, { recursive: true })
  await writeFile(join(extraMetadata, 'meta.json'), JSON.stringify({ id: extraSessionId, cwd: workspace, title: '第二个终端会话', mode: 'auto', status: 'idle', createdAt: now, updatedAt: now }))
  for (const name of ['events.jsonl', 'replay.jsonl']) await writeFile(join(extraMetadata, name), '')
  runtime = await launchRuntime({ root, machineId, serverUrl: config.serverUrl, userId: config.userId,
    credentials: { server: config.serverUrl, userId: config.userId, tokens: { accessToken: config.accessToken, refreshToken: 'unused-test-refresh', expiresAt: new Date(Date.now() + 3600_000).toISOString() } },
    env: process.platform === 'win32' ? {} : { SHELL: '/bin/sh' },
  })
  const host = await runtime.connect()
  await host.request('initialize', { protocolVersion: 1, clientCapabilities: { _meta: { role: 'capability' } } })
  await host.request('_monkeyai/device/remote/set', { enabled: true })
  let status: { phase: string; reason?: string } = { phase: '' }
  const deadline = Date.now() + 10_000
  while (Date.now() < deadline) {
    status = await host.request('_monkeyai/device/remote/status', {})
    if (status.phase === 'online') break
    await new Promise(resolve => setTimeout(resolve, 25))
  }
  assert.equal(status.phase, 'online', 'runtime publish: ' + JSON.stringify(status))
  const response = await fetch(config.serverUrl + '/api/v1/endpoints/' + machineId + '/connections', {
    method: 'POST', headers: { Authorization: 'Bearer ' + config.accessToken, 'Content-Type': 'application/json' },
    body: JSON.stringify({ scopes: ['session:read', 'session:control', 'files:read'], supported_protocols: { acp: [1], runtime_api: [1] } }),
  })
  assert.equal(response.status, 200)
  const ticket = await response.json() as { http_base: string; ticket: string; connection_id: string }
  const endpoint = { httpBase: ticket.http_base, token: ticket.ticket, target: { serverId: config.serverId, userId: config.userId, machineId, name: '执行设备', transport: 'relay' as const } }
  const result = await new Promise<string>((resolve, reject) => {
    const child = spawn(process.execPath, [fileURLToPath(new URL('./terminal-client.integration.ts', import.meta.url))], { stdio: ['pipe', 'pipe', 'pipe'], timeout: 30_000 })
    let output = '', error = ''
    child.stdout.on('data', data => { output += String(data); if (output.length > 8192) child.kill() })
    child.stderr.on('data', data => { error = (error + String(data)).slice(-16_384) })
    child.on('error', reject)
    child.on('close', code => code === 0 ? resolve(output) : reject(new Error('terminal client failed: ' + error)))
    child.stdin.end(JSON.stringify({ endpoint, sessionId, marker, platform: process.platform === 'win32' ? 'windows' : process.platform }) + '\n')
  })
  assert.equal(JSON.parse(result).ok, true)
  assert.equal((await readFile(join(workspace, 'terminal-client.txt'), 'utf8')).trim(), marker)
  await assert.rejects(stat(join(workspace, 'terminal-old-controller.txt')), { code: 'ENOENT' })
  const connection = async (restricted: boolean) => {
    const response = await fetch(config.serverUrl + '/api/v1/endpoints/' + machineId + '/connections', {
      method: 'POST', headers: { Authorization: 'Bearer ' + config.accessToken, 'Content-Type': 'application/json' },
      body: JSON.stringify({ ...(restricted ? { connection_id: ticket.connection_id } : {}), scopes: restricted ? ['session:read', 'files:read'] : ['session:read', 'session:control', 'files:read'], supported_protocols: { acp: [1], runtime_api: [1] } }),
    })
    assert.equal(response.status, 200)
    const next = await response.json() as { http_base: string; ticket: string }
    return { ...endpoint, httpBase: next.http_base, token: next.ticket }
  }
  const capacity = await terminalCapacityProbe({ host, endpoint, sessionIds: [sessionId, extraSessionId], restrict: async () => { await connection(true) }, renew: () => connection(false) })
  process.stdout.write(JSON.stringify({ ok: true, actualRuntime: true, actualRelay: true, capacity }) + '\n')
} finally {
  await runtime?.dispose()
  await rm(root, { recursive: true, force: true })
}
