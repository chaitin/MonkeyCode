// 真实 Electron HTTP + electron-updater 集成测试，只下载临时文件，绝不调用安装器。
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
  writeFileSync(join(dir, 'controller.cjs'), compiled.replaceAll('require("semver")', `require(${JSON.stringify(require.resolve('semver'))})`))
  copyFileSync(new URL('./fixtures/updater-http.cjs', import.meta.url), join(dir, 'index.cjs'))
  writeFileSync(join(dir, 'package.json'), JSON.stringify({ name: 'monkeyai-updater-smoke', version: '26.904.2', main: 'index.cjs' }))
  const updater = require.resolve('electron-updater')
  writeFileSync(join(dir, 'config.json'), JSON.stringify({ updater, executor: join(dirname(updater), 'electronHttpExecutor.js'), yaml: require.resolve('js-yaml') }))
  const output = execFileSync(require('electron'), [dir], { env: electronEnvironment(), encoding: 'utf8', timeout: 30000 })
  console.log(output.trim())
} finally {
  rmSync(dir, { recursive: true, force: true })
}
