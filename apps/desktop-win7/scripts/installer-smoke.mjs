/**
 * [INPUT]: 依赖真实 NSIS 安装包、统一产物命名和 Windows 执行环境；--unsigned 选择未签名包。
 * [OUTPUT]: 验证 CHECKONLY 执行前置检查后退出，未创建指定安装目录。
 * [POS]: 安装前置烟测；仅在运行系统上提供执行证据。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync, mkdirSync } from 'node:fs'
import { tmpdir, release } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { parseArgs } from 'node:util'
import { artifactPrefixes } from '../../../scripts/package-target.mjs'

if (process.platform !== 'win32') throw new Error('The installer smoke requires a Windows host; compiling it is not execution evidence')
const desktop = fileURLToPath(new URL('../', import.meta.url))
const { version } = JSON.parse(readFileSync(join(desktop, 'package.json'), 'utf8'))
const { values } = parseArgs({ options: { unsigned: { type: 'boolean' } } })
const name = artifactPrefixes({ productName: 'MonkeyAI Legacy', version }, { os: 'win', arch: 'x64', flavor: 'win7', unsigned: values.unsigned })[0] + 'exe'
const installer = join(desktop, 'dist', name)
const directory = mkdtempSync(join(tmpdir(), 'monkeyai-installer-check-'))
const target = join(directory, 'must-not-install')
try {
  execFileSync(installer, ['/S', '/CHECKONLY', `/D=${target}`], { timeout: 60000, windowsHide: true, stdio: 'pipe' })
  assert.equal(existsSync(target), false, '/CHECKONLY must return before installing application files')
  const evidence = { version, installer, os: release(), arch: process.arch, checkOnly: true, exitCode: 0, noApplicationFilesInstalled: true, win7: /^6\.1\.7601(?:\.|$)/.test(release()) }
  const evidenceDirectory = fileURLToPath(new URL('../../../.cache/win7-installer/', import.meta.url))
  mkdirSync(evidenceDirectory, { recursive: true })
  writeFileSync(join(evidenceDirectory, 'preflight.json'), JSON.stringify(evidence, null, 2) + '\n')
  console.log('WIN7_INSTALLER_PREFLIGHT_OK ' + JSON.stringify(evidence))
} finally {
  rmSync(directory, { recursive: true, force: true })
}
