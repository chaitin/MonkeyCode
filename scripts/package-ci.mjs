/**
 * [INPUT]: 依赖统一发行配置、公证环境与实际打包入口。
 * [OUTPUT]: 校验 CI 发行参数，准备临时公证密钥并转发打包退出码。
 * [POS]: tag 打包执行入口；与依赖安装前的预检共用同一配置规则。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
import { execFileSync } from 'node:child_process'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { withNotarizationEnvironment } from './notarization.mjs'
import { parsePackageArgs, validateReleaseEnvironment } from './package-config.mjs'

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..')
try {
  validateReleaseEnvironment(process.env, parsePackageArgs(process.argv.slice(2)))
  await withNotarizationEnvironment(env => execFileSync(process.execPath, [join(root, 'scripts/package.mjs'), ...process.argv.slice(2)], { cwd: root, env, stdio: 'inherit' }))
} catch (error) {
  console.error(`[package-ci] ${error.message}`)
  process.exitCode = Number.isInteger(error.status) && error.status > 0 ? error.status : 1
}
