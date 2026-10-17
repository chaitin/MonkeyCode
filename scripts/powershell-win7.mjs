/**
 * [INPUT]: 依赖固定子模块源码摘要与 PowerShell 2.0 替换清单。
 * [OUTPUT]: 生成 Go overlay 和来源记录，校验链接的编码与剪贴板代码。
 * [POS]: 引擎的兼容 overlay；只写暂存目录，不改上游源码。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
import { createHash } from 'node:crypto'
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { basename, join } from 'node:path'

const lockFile = new URL('../build/toolchains/powershell-win7.lock.json', import.meta.url)
export const powerShellLock = JSON.parse(readFileSync(lockFile, 'utf8'))
const digest = data => createHash('sha256').update(data).digest('hex')
const sourceText = file => readFileSync(file, 'utf8').replaceAll('\r\n', '\n')
const recipe = () => digest(sourceText(lockFile) + sourceText(new URL(import.meta.url)))

export function applyPowerShellPatch(source, file) {
  source = source.replaceAll('\r\n', '\n')
  if (digest(source) !== file.sourceSha256) throw new Error(`PowerShell overlay source changed: ${file.path}`)
  let output = source
  for (const { from, to } of file.replacements) {
    if (output.split(from).length !== 2) throw new Error(`Ambiguous PowerShell overlay: ${file.path}`)
    output = output.replace(from, to)
  }
  if (digest(output) !== file.outputSha256) throw new Error(`PowerShell overlay output changed: ${file.path}`)
  return output
}

export function powerShellProvenance(sourceDirectory) {
  for (const file of powerShellLock.files) applyPowerShellPatch(readFileSync(join(sourceDirectory, file.path), 'utf8'), file)
  return { minimumVersion: powerShellLock.minimumVersion, recipeSha256: recipe(), files: powerShellLock.files.map(({ path, sourceSha256, outputSha256 }) => ({ path, sourceSha256, outputSha256 })) }
}

export function preparePowerShellOverlay(sourceDirectory, staging) {
  const directory = join(staging, 'powershell')
  mkdirSync(directory, { recursive: true })
  const replacements = {}
  for (const file of powerShellLock.files) {
    const source = join(sourceDirectory, file.path)
    const output = join(directory, basename(file.path))
    writeFileSync(output, applyPowerShellPatch(readFileSync(source, 'utf8'), file))
    replacements[source] = output
  }
  return { replacements, record: powerShellProvenance(sourceDirectory) }
}

export function verifyPowerShellPayload(bytes) {
  for (const marker of ['[Console]::OutputEncoding = New-Object System.Text.UTF8Encoding $false;', 'Execute Windows PowerShell 2.0-compatible commands.']) {
    if (!bytes.includes(Buffer.from(marker))) throw new Error(`PowerShell compatibility code missing from engine: ${marker}`)
  }
  if (bytes.includes(Buffer.from('$image = Get-Clipboard -Format Image'))) throw new Error('The engine still links the PowerShell 5 clipboard command')
  return { commandPrefix: true, toolDescription: true, clipboard: bytes.includes(Buffer.from('[System.Windows.Forms.Clipboard]::GetImage()')) ? 'linked' : 'not linked in this engine entry' }
}
