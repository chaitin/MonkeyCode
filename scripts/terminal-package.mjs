/**
 * [INPUT]: 依赖已组装安装包的 Resources/bin、实际 runtime、引擎和终端协议探针。
 * [OUTPUT]: 验证包内终端和 Windows 的随包 WinPTY 资源，保存二进制摘要和执行结果；所有运行数据使用临时 profile。
 * [POS]: 发行内容与终端行为之间的门禁；不替代安装、GUI 或双机验收。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
import { createHash } from 'node:crypto'
import { createRequire } from 'node:module'
import { mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { parseArgs } from 'node:util'
import { binaryMatchesTarget } from './package-native.mjs'
import { inspectRuntimeWinpty } from './native-win7.mjs'

const { values } = parseArgs({ options: { resources: { type: 'string' }, report: { type: 'string' } } })
if (!values.resources) throw new Error('Usage: node scripts/terminal-package.mjs --resources <Resources> [--report <result.json>]')
const resources = resolve(values.resources), suffix = process.platform === 'win32' ? '.exe' : ''
const binary = join(resources, 'bin', 'monkeyai-runtime' + suffix)
if (!binaryMatchesTarget(binary, { os: { darwin: 'mac', win32: 'win', linux: 'linux' }[process.platform], arch: process.arch })) throw new Error('Packaged terminal verification requires matching host Node and runtime architectures')
// Windows 包的 runtime 旁边必须有锁定的 WinPTY：1809 一代系统没有可用的 ConPTY 时靠它；签过名的文件按未签名载荷核对
if (process.platform === 'win32') inspectRuntimeWinpty(join(resources, 'bin', 'winpty'), { allowSigned: true })
const digest = file => createHash('sha256').update(readFileSync(file)).digest('hex')
const before = digest(binary)
process.env.MONKEYAI_RUNTIME_BIN = binary
const { launchRuntime } = await import('../packages/contract/src/launch.ts')
const { WebSocket } = createRequire(new URL('../packages/contract/package.json', import.meta.url))('ws')
const { seedTerminalSession, connectACP, checkTerminal } = createRequire(import.meta.url)('./fixtures/terminal-service-smoke.cjs')
const root = mkdtempSync(join(tmpdir(), 'monkeyai-packaged-terminal-')), workspace = join(root, '中文 workspace')
const sessionId = seedTerminalSession(join(root, 'profile'), workspace)
let runtime, client, result
try {
  runtime = await launchRuntime({ root, engineBin: join(resources, 'bin', 'ohmyagent' + suffix), env: process.platform === 'win32' ? {} : { SHELL: '/bin/sh' } })
  const base = runtime.endpoint.httpBase.replace(/^http/, 'ws')
  client = await connectACP(WebSocket, base, runtime.endpoint.token)
  const initialized = await client.request('initialize', { protocolVersion: 1, clientCapabilities: {} })
  const terminal = await checkTerminal({ client, initialized, WebSocket, base, token: runtime.endpoint.token, sessionId, workspace })
  if (digest(binary) !== before) throw new Error('Packaged runtime changed during verification')
  result = { schema: 1, packaged: true, version: runtime.version, platform: process.platform, architecture: process.arch, runtimeSha256: before, licensesSha256: digest(join(resources, 'bin/monkeyai-runtime-LICENSES.txt')), terminal }
} finally {
  client?.close()
  await runtime?.dispose()
  rmSync(root, { recursive: true, force: true })
}
if (values.report) { mkdirSync(dirname(resolve(values.report)), { recursive: true }); writeFileSync(resolve(values.report), JSON.stringify(result, null, 2) + '\n') }
process.stdout.write(JSON.stringify(result) + '\n')
