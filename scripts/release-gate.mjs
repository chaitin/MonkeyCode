/**
 * [INPUT]: 依赖 git 工作区状态、HEAD 上的 tag、origin/main 与版本格式规则。
 * [OUTPUT]: 提供 releaseGateProblems：发行包只能从干净、打了版本 tag、已在 main 上的提交构建。
 * [POS]: 发行模式的门禁；package.mjs 与 release-preflight 共用，本地出包和 CI 走同一套规则。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
import { execFileSync } from 'node:child_process'
import { compareVersions, isValidVersion, parseVersion } from './version-format.mjs'

/** 在项目目录里执行 git，返回去掉首尾空白的输出；非零退出抛错，error.status 是退出码 */
export function runGit(project, args) {
  return execFileSync('git', ['-C', project, ...args], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim()
}

/** 已有的、比 tag 更高的版本 tag；electron-updater 按 semver 比较，发了更高的号就不能再回头 */
export function newerReleaseTags(tag, tags) {
  return tags
    .filter(other => other !== tag && isValidVersion(parseVersion(other)) && compareVersions(other, tag) > 0)
    .sort(compareVersions)
}

/** 发行门禁的问题列表；空数组表示可以出发行包 */
export function releaseGateProblems(project, version, { env = process.env, git = runGit } = {}) {
  const problems = []
  const tag = `v${version}`
  // porcelain 输出带未跟踪文件和子模块状态；被 git 忽略的构建产物不算
  const status = git(project, ['status', '--porcelain'])
  if (status) {
    const lines = status.split('\n')
    problems.push(`工作区有未提交的改动或未跟踪的文件，共 ${lines.length} 项：${lines.slice(0, 5).join('、')}${lines.length > 5 ? '…' : ''}`)
  }
  const pointing = git(project, ['tag', '--points-at', 'HEAD']).split('\n').filter(Boolean)
  if (!pointing.includes(tag)) problems.push(`HEAD 没有 ${tag} 标签；发行包必须从打了版本 tag 的提交构建`)
  const newer = newerReleaseTags(tag, git(project, ['tag', '--list', 'v*']).split('\n').filter(Boolean))
  if (newer.length) problems.push(`已存在更高的版本 tag：${newer.slice(-3).join('、')}；electron-updater 不会降级`)
  try {
    git(project, ['merge-base', '--is-ancestor', 'HEAD', 'origin/main'])
  } catch (error) {
    problems.push(error.status === 1 ? 'HEAD 不在 origin/main 上；发行版本必须来自已合入主干的提交' : '本地没有 origin/main，请先 git fetch origin main')
  }
  if (env.MONKEYAI_OHMYAGENT_SRC?.trim()) problems.push('发行包不接受 MONKEYAI_OHMYAGENT_SRC 覆盖引擎源码，引擎必须来自锁定的子模块')
  return problems
}

export function assertReleaseGate(project, version, options) {
  const problems = releaseGateProblems(project, version, options)
  if (problems.length) {
    throw new Error(`发行包必须从干净、打了 tag 且在 main 上的提交构建：\n  ${problems.join('\n  ')}\n本地试装请加 --dir 或 --no-update。`)
  }
}
