/**
 * [INPUT]: 依赖共享发布者匹配、PowerShell 2.0 验签、文件摘要、父目录锁与安装前回调。
 * [OUTPUT]: 提供签名验证、文件身份与受保护安装启动；验签进程失败时说明是超时、退出码还是错误输出。
 * [POS]: Win7 更新安全边界；任何验证失败都拒绝安装。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
import { execFile, spawn, type ExecFileOptions, type ChildProcessWithoutNullStreams, type SpawnOptionsWithoutStdio } from 'node:child_process'
import { createHash } from 'node:crypto'
import { createReadStream } from 'node:fs'
import { lstat } from 'node:fs/promises'
import { win32 } from 'node:path'
import { publisherMatches, validatePublishers } from './publisher-dn.mts'
import { updateFileLockSource } from './update-file-lock.ts'

export type SignatureRunner = (executable: string, args: string[], options: ExecFileOptions) => Promise<string>
/** 下载后验签给 PowerShell 的时间：PowerShell 2.0 冷启动、编译文件锁、校验约 150 MB 的安装包，再加安全软件的检查 */
export const VERIFY_TIMEOUT_MS = 60_000

/** 失败原因写进错误信息，宿主记进日志：超时、退出码和错误输出要分得清 */
function runnerFailure(error: (Error & { code?: unknown; killed?: boolean; signal?: unknown }) | null, stderr: string, timeout: number | undefined): Error {
  const output = stderr.replace(/\s+/g, ' ').trim().slice(0, 300)
  const reason = error?.killed ? `timed out after ${Math.round((timeout ?? 0) / 1000)} s`
    : typeof error?.code === 'number' ? `PowerShell exited with code ${error.code}`
    : error ? (typeof error.code === 'string' ? error.code : error.message)
    : 'PowerShell wrote to stderr'
  return new Error(`Unable to verify the update signature: ${reason}${output ? `; stderr: ${output}` : ''}`)
}

/**
 * 默认的验签执行器。输入管道必须立即关闭：execFile 给子进程的 stdin 是一直开着的管道，
 * PowerShell 2.0 输出完结果后还会等它关闭，最后被超时杀掉（命令行另带 -InputFormat None）
 */
export const runSignatureVerifier: SignatureRunner = (executable, args, options) => new Promise((resolve, reject) => {
  const child = execFile(executable, args, { ...options, encoding: 'utf8' }, (error, stdout, stderr) => {
    if (error || stderr.trim()) reject(runnerFailure(error, stderr, options.timeout))
    else resolve(stdout)
  })
  child.stdin?.end()
})

export const updateSignatureScript = `
$ErrorActionPreference = 'Stop'
$guard = $null
try {
  if ($PSVersionTable.PSVersion -lt [Version]'2.0') { throw 'PowerShell 2.0 is required' }
  Add-Type -TypeDefinition @'
${updateFileLockSource}
'@
  $guard = New-Object MonkeyAIUpdateFileLock $env:MONKEYAI_VERIFY_UPDATE_FILE
  $file = $guard.Path
  $command = Get-Command Microsoft.PowerShell.Security\\Get-AuthenticodeSignature -CommandType Cmdlet -ErrorAction Stop
  if ($command.Parameters.ContainsKey('LiteralPath')) {
    $signatures = @(& $command -LiteralPath $file)
  } else {
    $signatures = @(& $command -FilePath ([System.Management.Automation.WildcardPattern]::Escape($file)))
  }
  if ($signatures.Count -ne 1) { throw 'Expected one signature result' }
  $signature = $signatures[0]
  $subject = ''
  if ($null -ne $signature.SignerCertificate) { $subject = $signature.SignerCertificate.Subject }
  $product = [System.Diagnostics.FileVersionInfo]::GetVersionInfo($file).ProductName
  [Console]::WriteLine('MONKEYAI_AUTHENTICODE_V2')
  [Console]::WriteLine(([int]$signature.Status).ToString([System.Globalization.CultureInfo]::InvariantCulture))
  foreach ($value in @([string]$signature.Path, [string]$subject, [string]$product)) {
    [Console]::WriteLine([Convert]::ToBase64String([System.Text.Encoding]::UTF8.GetBytes($value)))
  }
  [Console]::WriteLine($guard.Sha512())
  if ($env:MONKEYAI_VERIFY_UPDATE_MODE -eq 'install') {
    # 等待父进程确认发布者、摘要和运行时回收；EOF 或拒绝都不启动安装。
    if ([Console]::ReadLine() -ne 'INSTALL') { throw 'Installation not authorized' }
    $start = New-Object System.Diagnostics.ProcessStartInfo
    $start.FileName = $file
    $start.Arguments = $env:MONKEYAI_VERIFY_UPDATE_ARGS
    $start.UseShellExecute = $true
    $process = [System.Diagnostics.Process]::Start($start)
    if ($null -eq $process) { throw 'Installer did not start' }
    [Console]::WriteLine('MONKEYAI_UPDATE_STARTED')
    # 安装期间保持文件锁，生命周期独立于桌面进程。
    $process.WaitForExit()
    $process.Dispose()
  }
} catch { exit 1 } finally { if ($null -ne $guard) { $guard.Dispose() } }
`

// PowerShell 2.0 用 ASCII 信封传输，不依赖 JSON cmdlet 或控制台编码。
// 只接受一个结果及规范 Base64。
export function parseSignatureResult(stdout: string): { status: number; path: string; subject: string; product: string; sha512: string } {
  const lines = stdout.replace(/^\uFEFF/, '').split(/\r?\n/)
  if (lines.at(-1) === '') lines.pop()
  const invalid = () => new Error('Invalid update signature verification result')
  if (lines.length !== 6 || lines[0] !== 'MONKEYAI_AUTHENTICODE_V2' || !/^[0-6]$/.test(lines[1]!) || !/^[A-Za-z0-9+/]{86}==$/.test(lines[5]!)) throw invalid()
  if (Buffer.from(lines[5]!, 'base64').toString('base64') !== lines[5]) throw invalid()
  const decode = (value: string): string => {
    if (!/^(?:[A-Za-z0-9+/]{4})*(?:[A-Za-z0-9+/]{2}==|[A-Za-z0-9+/]{3}=)?$/.test(value)) throw invalid()
    const bytes = Buffer.from(value, 'base64')
    if (bytes.toString('base64') !== value) throw invalid()
    try { return new TextDecoder('utf-8', { fatal: true }).decode(bytes) } catch { throw invalid() }
  }
  return { status: Number(lines[1]), path: decode(lines[2]!), subject: decode(lines[3]!), product: decode(lines[4]!), sha512: lines[5]! }
}

async function fingerprint(file: string): Promise<{ identity: string; sha512: string }> {
  const stat = await lstat(file, { bigint: true })
  if (!stat.isFile() || stat.isSymbolicLink()) throw new Error('Update must be a regular file')
  const hash = createHash('sha512')
  for await (const chunk of createReadStream(file)) hash.update(chunk)
  const sha512 = hash.digest('base64')
  return { identity: [stat.dev, stat.ino, stat.size, stat.mtimeNs, sha512].join(':'), sha512 }
}

function verifierCommand(file: string, windowsDirectory?: string) {
  const env = { ...process.env }
  for (const name of Object.keys(env)) if (name.toLowerCase() === 'psmodulepath' || name.toLowerCase().startsWith('monkeyai_verify_update_')) delete env[name]
  const executable = win32.join(windowsDirectory ?? process.env.SystemRoot ?? 'C:\\Windows', 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe')
  env.PSModulePath = win32.join(win32.dirname(executable), 'Modules')
  env.MONKEYAI_VERIFY_UPDATE_FILE = file
  env.MONKEYAI_VERIFY_UPDATE_MODE = 'verify'
  // -InputFormat None：不把输入管道当作命令输入去读。不加时 PowerShell 2.0 会一直等输入管道关闭才退出；
  // 安装模式用 [Console]::ReadLine() 读授权，不受影响（Win7 实机已验证）
  return { executable, args: ['-NoLogo', '-NoProfile', '-NonInteractive', '-InputFormat', 'None', '-EncodedCommand', Buffer.from(updateSignatureScript, 'utf16le').toString('base64')], env }
}

function validateResult(publishers: string[], file: string, sha512: string, stdout: string): void {
  const result = parseSignatureResult(stdout)
  if (!result || result.status !== 0 || typeof result.path !== 'string' || typeof result.subject !== 'string') throw new Error('Update signature is not valid')
  if (result.product !== 'MonkeyAI Legacy') throw new Error('Update is not a MonkeyAI Legacy installer')
  if (win32.resolve(result.path).toLowerCase() !== win32.resolve(file).toLowerCase()) throw new Error('Signature was verified for a different file')
  if (!publisherMatches(publishers, result.subject)) throw new Error('Update publisher does not match the trusted publisher')
  if (sha512 !== result.sha512) throw new Error('Update changed during signature verification')
}

/** 下载后验证；安装前再次验证并将锁持有至安装进程退出。 */
export async function verifyUpdateSignature(publishers: string[], file: string, options: { run?: SignatureRunner; windowsDirectory?: string } = {}): Promise<null> {
  validatePublishers(publishers)
  const before = await fingerprint(file)
  const { executable, args, env } = verifierCommand(file, options.windowsDirectory)
  const stdout = await (options.run ?? runSignatureVerifier)(executable, args, { env, windowsHide: true, timeout: VERIFY_TIMEOUT_MS, maxBuffer: 64 * 1024 })
  validateResult(publishers, file, before.sha512, stdout)
  if (before.identity !== (await fingerprint(file)).identity) throw new Error('Update changed during signature verification')
  return null
}

type SignatureSpawner = (executable: string, args: string[], options: SpawnOptionsWithoutStdio) => ChildProcessWithoutNullStreams

// 以 Windows argv 规则编码参数；路径和发布者都不拼进脚本源码。
export function quoteWindowsArgument(value: string): string {
  if (/[\0\r\n]/.test(value)) throw new Error('Invalid installer argument')
  return '"' + value.replace(/(\\*)"/g, '$1$1\\"').replace(/\\+$/, '$&$&') + '"'
}

/** 安装器带锁启动后才完成；授权前等待宿主回收运行时。 */
export async function installVerifiedUpdate(publishers: string[], file: string, args: string[], expectedSha512: string, options: { spawn?: SignatureSpawner; windowsDirectory?: string; timeout?: number; beforeLaunch?: () => Promise<void> } = {}): Promise<void> {
  validatePublishers(publishers)
  const before = await fingerprint(file)
  if (before.sha512 !== expectedSha512) throw new Error('Update no longer matches the downloaded release')
  const command = verifierCommand(file, options.windowsDirectory)
  command.env.MONKEYAI_VERIFY_UPDATE_MODE = 'install'
  command.env.MONKEYAI_VERIFY_UPDATE_ARGS = args.map(quoteWindowsArgument).join(' ')
  await new Promise<void>((resolve, reject) => {
    const child = (options.spawn ?? spawn)(command.executable, command.args, { env: command.env, windowsHide: true, detached: true })
    let output = '', approved = false, settled = false
    const timeout = setTimeout(() => fail(new Error('Update verification or installer launch timed out')), options.timeout ?? 90_000)
    function fail(error: Error) {
      if (settled) return
      settled = true
      clearTimeout(timeout)
      child.stdin.destroy()
      child.kill()
      reject(error)
    }
    child.on('error', fail)
    child.stdin.on('error', fail)
    child.stderr.on('data', () => fail(new Error('Unable to verify or start the update')))
    child.stdout.setEncoding('utf8')
    child.stdout.on('data', (data: string) => {
      if (settled) return
      output += data
      if (output.length > 64 * 1024) { fail(new Error('Invalid update verification output')); return }
      if (!approved) {
        if ((output.match(/\n/g) ?? []).length < 6) return
        try { validateResult(publishers, file, expectedSha512, output) } catch (error) { fail(error as Error); return }
        approved = true
        output = ''
        void Promise.resolve().then(() => options.beforeLaunch?.()).then(() => { if (!settled) child.stdin.end('INSTALL\n') }).catch(fail)
      } else if (output.includes('\n')) {
        if (output.replace(/\r?\n$/, '') !== 'MONKEYAI_UPDATE_STARTED') { fail(new Error('Invalid installer launch result')); return }
        settled = true
        clearTimeout(timeout)
        child.stdout.destroy()
        child.stderr.destroy()
        child.unref()
        resolve()
      }
    })
    child.on('exit', () => fail(new Error('Update verifier exited before starting the installer')))
  })
}
