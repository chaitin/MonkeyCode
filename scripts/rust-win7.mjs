/**
 * [INPUT]: 依赖 Windows MSVC 或锁定的微软 SDK/LLVM、固定 Rust 与 PE 解析器。
 * [OUTPUT]: 提供原生及交叉构建环境、源码指纹、工具链记录与静态 CRT 检查。
 * [POS]: 两个 Win7 Rust 程序的共同边界；两个构建路径共用 API/CRT 与来源校验。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
import { execFileSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { readFileSync, readdirSync, lstatSync } from 'node:fs'
import { join, relative } from 'node:path'
import { fileURLToPath } from 'node:url'
import { inspectWin7Imports } from './win7-imports.mjs'
import { peUnsignedPayload } from './pe-file.mjs'
import { crossMsvc, inspectCrossMsvc } from './msvc-win7.mjs'

export const digest = data => createHash('sha256').update(data).digest('hex')
export const officeLock = JSON.parse(readFileSync(new URL('../build/toolchains/office-win7.lock.json', import.meta.url), 'utf8'))

export function treeHash(directory) {
  const hash = createHash('sha256')
  function walk(path) {
    for (const entry of readdirSync(path, { withFileTypes: true }).sort((a, b) => a.name.localeCompare(b.name, 'en'))) {
      if (['target', '.git'].includes(entry.name)) continue
      const file = join(path, entry.name)
      if (entry.isSymbolicLink()) throw new Error(`Source symlink is not supported: ${file}`)
      if (entry.isDirectory()) walk(file)
      else if (entry.isFile()) hash.update(relative(directory, file).replaceAll('\\', '/') + '\0').update(readFileSync(file)).update('\0')
    }
  }
  walk(directory)
  return hash.digest('hex')
}

export function rustEnvironment(channel, source, targetDirectory, environment = process.env) {
  const env = { ...environment }
  // 外部参数不能提高 API 基线或切回动态 CRT。
  for (const key of Object.keys(env)) if (/^(?:RUSTFLAGS|CARGO_ENCODED_RUSTFLAGS|CFLAGS.*|CXXFLAGS.*|CL|_CL_|CC_.+|CXX_.+)$/i.test(key)) delete env[key]
  return { ...env, RUSTUP_HOME: env.RUSTUP_HOME || fileURLToPath(new URL('../.cache/win7-rustup', import.meta.url)), CARGO_HOME: env.CARGO_HOME || fileURLToPath(new URL('../.cache/win7-cargo', import.meta.url)),
    RUSTUP_TOOLCHAIN: channel, CARGO_TARGET_DIR: targetDirectory, CARGO_INCREMENTAL: '0', PCRE2_SYS_STATIC: '1', CARGO_PROFILE_RELEASE_DEBUG: '0',
    CFLAGS: '/D_WIN32_WINNT=0x0601 /DWINVER=0x0601 /MT', CXXFLAGS: '/D_WIN32_WINNT=0x0601 /DWINVER=0x0601 /MT',
    CARGO_ENCODED_RUSTFLAGS: ['-C', 'panic=abort', '-C', 'target-feature=+crt-static', '-C', 'link-arg=/SUBSYSTEM:CONSOLE,6.01', '-C', 'link-arg=/Brepro', '-C', 'link-arg=/DEBUG:NONE', `--remap-path-prefix=${source}=/source`].join('\x1f') }
}

export function nativeMsvc(environment = process.env, platform = process.platform, run = execFileSync) {
  if (platform !== 'win32') throw new Error('Win7 Rust builds require a Windows x64 MSVC runner; cross-SDK archives are not accepted')
  if (!environment.VCToolsInstallDir || !environment.VCToolsVersion || !environment.WindowsSdkDir || !environment.WindowsSDKVersion || environment.VSCMD_ARG_TGT_ARCH !== 'x64') throw new Error('Run in the Visual Studio x64 developer environment (VsDevCmd.bat -arch=x64)')
  const cl = run('where.exe', ['cl.exe'], { env: environment, encoding: 'utf8' }).trim().split(/\r?\n/)[0]
  const linker = run('where.exe', ['link.exe'], { env: environment, encoding: 'utf8' }).trim().split(/\r?\n/)[0]
  for (const file of [cl, linker]) {
    if (!file.toLowerCase().startsWith(environment.VCToolsInstallDir.toLowerCase()) || !lstatSync(file).isFile()) throw new Error(`Compiler is outside the selected Visual Studio installation: ${file}`)
  }
  return { kind: 'windows-msvc', toolsVersion: environment.VCToolsVersion.trim(), sdkVersion: environment.WindowsSDKVersion.replace(/[\\/]+$/, ''), clSha256: digest(readFileSync(cl)), linkerSha256: digest(readFileSync(linker)), runnerImage: environment.ImageVersion ?? null }
}

export function rustBuildEnvironment(channel, source, targetDirectory, environment = process.env) {
  const env = rustEnvironment(channel, source, targetDirectory, environment)
  return process.platform === 'win32' ? { env, record: nativeMsvc(env) } : crossMsvc(channel, env)
}

export function inspectRustBuildHost(record) {
  if (record?.kind === 'windows-msvc') return record
  return inspectCrossMsvc(record)
}

export function inspectRustBinary(data, label) {
  const pe = inspectWin7Imports(data, label)
  if (pe.machine !== 0x8664 || [pe.osVersion, pe.subsystemVersion].some(([major, minor]) => major > 6 || major === 6 && minor > 1)) throw new Error(`Invalid Win7 PE target: ${label}`)
  if (pe.imports.some(entry => /(?:vcruntime|msvcp|ucrtbase|api-ms-win-crt)/i.test(entry.library))) throw new Error(`${label} must statically link its CRT`)
  return { machine: pe.machine, osVersion: pe.osVersion, subsystemVersion: pe.subsystemVersion, imports: pe.imports, payloadSha256: digest(peUnsignedPayload(data)) }
}

export function rustVersion(channel, environment, run = execFileSync) {
  const text = run('rustc', ['--version', '--verbose'], { env: { ...environment, RUSTUP_TOOLCHAIN: channel }, encoding: 'utf8' }).trim()
  const expected = channel.startsWith('nightly-') ? officeLock.rustVersion : channel
  if (!text.startsWith(`rustc ${expected} `)) throw new Error(`Unexpected compiler for ${channel}: ${text.split('\n')[0]}`)
  return text
}
