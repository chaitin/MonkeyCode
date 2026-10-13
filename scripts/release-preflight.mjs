/**
 * [INPUT]: 依赖版本约定、发行门禁、纯 Node 打包配置与公证环境校验。
 * [OUTPUT]: 提供发行预检；显式 --unsigned 仅豁免签名公证，保留版本与来源门禁。
 * [POS]: tag 流程的前置门禁；校验 tag、工作区、主干归属与配置，不构建或发布产物。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
import { dirname, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { isMain } from './is-main.mjs'
import { verifyRelease } from './verify-release.mjs'
import { parsePackageArgs, validateReleaseEnvironment } from './package-config.mjs'
import { withNotarizationEnvironment } from './notarization.mjs'
import { assertReleaseGate } from './release-gate.mjs'

export async function verifyReleasePreflight(project, tag, args, environment = process.env, { git } = {}) {
  const version = verifyRelease(project, tag)
  // tag 流程里 HEAD 就是 tag 指向的提交；门禁同时要求工作区干净、这个 tag 是最高版本、提交已在 origin/main 上
  assertReleaseGate(project, version, { env: environment, git })
  const target = parsePackageArgs(args)
  validateReleaseEnvironment(environment, target)
  if (!target.unsigned) await withNotarizationEnvironment(() => {}, environment)
  return { version, os: target.os, arch: target.arch }
}

if (isMain(import.meta.url)) {
  try {
    const root = resolve(dirname(fileURLToPath(import.meta.url)), '..')
    const result = await verifyReleasePreflight(root, process.argv[2], process.argv.slice(3))
    console.log(`发布配置校验通过：${result.version} ${result.os}-${result.arch}`)
  } catch (error) {
    console.error(`[release-preflight] ${error.message}`)
    process.exitCode = 1
  }
}
