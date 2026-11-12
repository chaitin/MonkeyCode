/**
 * [INPUT]: 依赖更新控制器、Windows 缓存恢复适配、发行配置、Electron 与本地 HTTP 夹具。
 * [OUTPUT]: 验证 Windows 缓存恢复、同进程换版与旧按钮追新、AppImage 差分；macOS 加验独立 blockmap 与全量回退。
 * [POS]: 桌面更新的网络验证入口；夹具只下载临时文件，不调用安装器。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
import { execFileSync } from 'node:child_process'
import { createRequire } from 'node:module'
import { copyFileSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { electronEnvironment } from './electron-environment.mjs'

const require = createRequire(import.meta.url)
const dir = mkdtempSync(join(tmpdir(), 'monkeyai-updater-smoke-'))
try {
  const ts = require('typescript')
  const source = readFileSync(new URL('../src/main/update-controller.ts', import.meta.url), 'utf8')
  const compiled = ts.transpileModule(source, { compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 } }).outputText
  writeFileSync(join(dir, 'controller.cjs'), compiled
    .replaceAll('require("semver")', `require(${JSON.stringify(require.resolve('semver'))})`)
    .replaceAll('require("@monkeyai/protocol")', `require(${JSON.stringify(require.resolve('@monkeyai/protocol'))})`))
  const windowsSource = readFileSync(new URL('../src/main/windows-updater.ts', import.meta.url), 'utf8')
  const windowsCompiled = ts.transpileModule(windowsSource, { compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 } }).outputText
  writeFileSync(join(dir, 'windows-updater.cjs'), windowsCompiled
    .replaceAll('require("electron-updater")', `require(${JSON.stringify(require.resolve('electron-updater'))})`)
    .replaceAll('require("electron-updater/out/providers/Provider")', `require(${JSON.stringify(require.resolve('electron-updater/out/providers/Provider'))})`))
  copyFileSync(new URL('./fixtures/updater-http.cjs', import.meta.url), join(dir, 'index.cjs'))
  writeFileSync(join(dir, 'package.json'), JSON.stringify({ name: 'monkeyai-updater-smoke', version: '26.904.2', main: 'index.cjs' }))
  const updater = require.resolve('electron-updater')
  const { publish } = require('js-yaml').load(readFileSync(new URL('../electron-builder.yml', import.meta.url), 'utf8'))
  writeFileSync(join(dir, 'config.json'), JSON.stringify({ updater, executor: join(dirname(updater), 'electronHttpExecutor.js'), yaml: require.resolve('js-yaml'), publish }))
  const output = execFileSync(require('electron'), [dir], { env: electronEnvironment(), encoding: 'utf8', timeout: 30000 })
  console.log(output.trim())
} finally {
  rmSync(dir, { recursive: true, force: true })
}
