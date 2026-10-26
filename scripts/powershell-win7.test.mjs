/**
 * [INPUT]: 依赖固定子模块源码摘要与 PowerShell 2.0 替换清单。
 * [OUTPUT]: 验证 PowerShell 2.0 改写、共享命令指引保留、源码校验与换行边界。
 * [POS]: 固定工具链与输入边界回归；使用隔离夹具。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { applyPowerShellPatch, powerShellLock, preparePowerShellOverlay, verifyPowerShellPayload } from './powershell-win7.mjs'

const source = fileURLToPath(new URL('../vendor/ohmyagent/', import.meta.url))
test('PowerShell overlay adapts command encoding and clipboard without changing the pinned submodule', t => {
  const directory = mkdtempSync(join(tmpdir(), 'monkeyai-powershell-overlay-'))
  t.after(() => rmSync(directory, { recursive: true, force: true }))
  const before = powerShellLock.files.map(file => readFileSync(join(source, file.path)))
  const overlay = preparePowerShellOverlay(source, directory)
  const outputs = Object.values(overlay.replacements).map(file => readFileSync(file))
  verifyPowerShellPayload(Buffer.concat(outputs))
  assert.equal(overlay.record.minimumVersion, '2.0')
  powerShellLock.files.forEach((file, index) => assert.deepEqual(readFileSync(join(source, file.path)), before[index]))
})

test('PowerShell overlay rejects changed upstream source and missing compiled compatibility code', () => {
  for (const file of powerShellLock.files) assert.throws(() => applyPowerShellPatch(readFileSync(join(source, file.path), 'utf8') + '\n', file), /source changed/)
  assert.throws(() => verifyPowerShellPayload(Buffer.from('unpatched engine')), /missing/)
})

test('PowerShell overlay preserves upstream command discovery guidance for both shells', () => {
  const file = powerShellLock.files.find(file => file.path === 'internal/tools/powershell.go')
  const output = applyPowerShellPatch(readFileSync(join(source, file.path), 'utf8'), file)
  assert.match(output, /return "Execute commands with PowerShell 7\+\.[^"\n]+" \+ shellDiscoveryGuidance/)
  assert.match(output, /return "Execute Windows PowerShell 2\.0-compatible commands\.[^"\n]+" \+ shellDiscoveryGuidance/)
})

test('CRLF submodule checkouts produce the same verified LF PowerShell overlay', () => {
  for (const file of powerShellLock.files) {
    const original = readFileSync(join(source, file.path), 'utf8').replaceAll('\r\n', '\n')
    const output = applyPowerShellPatch(original.replaceAll('\n', '\r\n'), file)
    assert.equal(output, applyPowerShellPatch(original, file))
    assert.equal(output.includes('\r\n'), false)
    assert.throws(() => applyPowerShellPatch(original.replaceAll('\n', '\r\n') + '// changed\r\n', file), /source changed/)
  }
})
