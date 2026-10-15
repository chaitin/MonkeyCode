/**
 * [INPUT]: 依赖打包产物目录、desktop 版本、ARTIFACT_OSS_* 配置与 PATH 上的 aliyun CLI。
 * [OUTPUT]: 提供 OSS 配置校验、目标路径计算、待传清单与上传执行；未配置时明确报错。
 * [POS]: desktop 发行的产物上传；ARTIFACT_OSS_ENDPOINT 为空时由 workflow 改走 GitHub artifact。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
import { execFileSync } from 'node:child_process'
import { existsSync, readFileSync, readdirSync, statSync } from 'node:fs'
import { basename, dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { parseArgs } from 'node:util'
import { isMain } from './is-main.mjs'

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..')

/** endpoint 是开关：配了才走 OSS，没配沿用 GitHub artifact */
export function ossConfigured(environment = process.env) {
  return Boolean(environment.ARTIFACT_OSS_ENDPOINT?.trim())
}

/** 配了 endpoint 就必须配齐 bucket 与凭据；错误一次说全，省得逐个试 */
export function ossProblems(environment = process.env) {
  const endpoint = environment.ARTIFACT_OSS_ENDPOINT?.trim()
  if (!endpoint) return ['未设置 ARTIFACT_OSS_ENDPOINT']
  const problems = []
  // endpoint 必须是纯域名：带协议或路径会拼出无效的 OSS 地址，这里提前拦下
  if (!/^[A-Za-z0-9][A-Za-z0-9.-]*$/.test(endpoint)) problems.push(`ARTIFACT_OSS_ENDPOINT 要写成域名（如 oss-cn-hangzhou.aliyuncs.com），不要带协议或路径：${endpoint}`)
  for (const key of ['ARTIFACT_OSS_BUCKET', 'ARTIFACT_OSS_ACCESS_KEY', 'ARTIFACT_OSS_SECRET_KEY']) {
    if (!environment[key]?.trim()) problems.push(`配置了 ARTIFACT_OSS_ENDPOINT 就必须同时配置 ${key}`)
  }
  return problems
}

/**
 * oss://<bucket>/<basepath>/<版本>/<平台>/<架构>/：带版本号隔离，历史产物不会被下一次发布覆盖。
 * basepath 为空时直接落在 bucket 根下；两端的斜杠都归一化掉，避免出现空路径段。
 */
export function ossDestination(version, target, bucket, basePath = '') {
  const segments = [bucket, ...basePath.split('/'), version, target.os, target.arch]
  return `oss://${segments.filter(segment => segment !== '').join('/')}/`
}

/** aliyun CLI 读这两个环境变量当 AccessKey，并忽略本机 profile，保证 CI 只认注入的凭据 */
export function ossEnvironment(environment = process.env) {
  return {
    ...environment,
    ALIBABA_CLOUD_ACCESS_KEY_ID: environment.ARTIFACT_OSS_ACCESS_KEY,
    ALIBABA_CLOUD_ACCESS_KEY_SECRET: environment.ARTIFACT_OSS_SECRET_KEY,
    ALIBABA_CLOUD_IGNORE_PROFILE: 'TRUE',
  }
}

/** 本次要传的东西：更新目录（安装包、latest*.yml、blockmap）与校验清单 */
export function artifactSources(project, target) {
  const output = join(project, 'apps/desktop/dist')
  return {
    updates: join(output, 'updates', target.os, target.arch),
    checksums: join(output, `SHA256SUMS-${target.os}-${target.arch}.txt`),
  }
}

/**
 * 上传命令。更新目录用 -r 整体上传，校验清单单独上传。
 * 都带 -f：CI 里没有终端，不能等待确认提示。
 */
export function ossCommands({ endpoint, destination, sources }) {
  return [
    { label: `更新目录 ${basename(sources.updates)}`, args: ['oss', 'cp', sources.updates + '/', destination, '-r', '-f', '-e', endpoint] },
    { label: `校验清单 ${basename(sources.checksums)}`, args: ['oss', 'cp', sources.checksums, destination + basename(sources.checksums), '-f', '-e', endpoint] },
  ]
}

/** 上传前的本地检查：目录与清单都必须存在且非空，宁可不传也不能传一半 */
export function artifactSourceProblems(sources) {
  const problems = []
  if (!existsSync(sources.updates)) problems.push(`更新目录不存在：${sources.updates}；发行打包会先生成它`)
  else if (!readdirSync(sources.updates).length) problems.push(`更新目录是空的：${sources.updates}`)
  if (!existsSync(sources.checksums)) problems.push(`校验清单不存在：${sources.checksums}`)
  else if (statSync(sources.checksums).size === 0) problems.push(`校验清单是空的：${sources.checksums}`)
  return problems
}

export function projectVersion(project) {
  return JSON.parse(readFileSync(join(project, 'apps/desktop/package.json'), 'utf8')).version
}

export function uploadArtifacts(project, target, { environment = process.env, run = (args, env) => execFileSync('aliyun', args, { env, stdio: 'inherit' }) } = {}) {
  const problems = ossProblems(environment)
  if (problems.length) throw new Error(`OSS 上传配置不完整：\n  ${problems.join('\n  ')}`)
  const sources = artifactSources(project, target)
  const missing = artifactSourceProblems(sources)
  if (missing.length) throw new Error(`没有可上传的产物：\n  ${missing.join('\n  ')}`)
  const version = projectVersion(project)
  const destination = ossDestination(version, target, environment.ARTIFACT_OSS_BUCKET.trim(), environment.ARTIFACT_OSS_BASE_PATH?.trim() ?? '')
  const env = ossEnvironment(environment)
  for (const command of ossCommands({ endpoint: environment.ARTIFACT_OSS_ENDPOINT.trim(), destination, sources })) {
    console.log(`[artifact-oss] 上传 ${command.label} → ${destination}`)
    run(command.args, env)
  }
  return { version, destination }
}

if (isMain(import.meta.url)) {
  try {
    const { values } = parseArgs({ args: process.argv.slice(2), options: { os: { type: 'string' }, arch: { type: 'string' } } })
    if (!values.os || !values.arch) throw new Error('用法：node scripts/artifact-oss.mjs --os <mac|win|linux> --arch <x64|arm64>')
    const result = uploadArtifacts(root, { os: values.os, arch: values.arch })
    console.log(`[artifact-oss] 完成：${result.destination}`)
  } catch (error) {
    console.error(`[artifact-oss] ${error.message}`)
    process.exitCode = 1
  }
}
