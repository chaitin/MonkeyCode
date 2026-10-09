/**
 * [INPUT]: 依赖版本约定、纯 Node 打包配置与公证环境校验。
 * [OUTPUT]: 提供 verifyReleasePreflight 与依赖安装前的发行预检入口。
 * [POS]: tag 流程的前置门禁；只校验配置，不构建或发布产物。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
import { dirname, resolve } from 'node:path'
import { existsSync, realpathSync } from 'node:fs'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { verifyRelease } from './verify-release.mjs'
import { parsePackageArgs, validateReleaseEnvironment } from './package-config.mjs'
import { withNotarizationEnvironment } from './notarization.mjs'

export async function verifyReleasePreflight(project, tag, args, environment = process.env) {
  const version = verifyRelease(project, tag)
  const target = parsePackageArgs(args)
  validateReleaseEnvironment(environment, target)
  await withNotarizationEnvironment(() => {}, environment)
  return { version, os: target.os, arch: target.arch }
}

if (process.argv[1] && existsSync(process.argv[1]) && import.meta.url === pathToFileURL(realpathSync(process.argv[1])).href) {
  try {
    const root = resolve(dirname(fileURLToPath(import.meta.url)), '..')
    const result = await verifyReleasePreflight(root, process.argv[2], process.argv.slice(3))
    console.log(`发布配置校验通过：${result.version} ${result.os}-${result.arch}`)
  } catch (error) {
    console.error(`[release-preflight] ${error.message}`)
    process.exitCode = 1
  }
}
