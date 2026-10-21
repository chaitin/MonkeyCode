/**
 * [INPUT]: 依赖 git 提交与 tag、package-config 宿主路径、固定工具链和桌面依赖版本。
 * [OUTPUT]: 提供构建信息的收集、写入 out/build-info.json 与从 app.asar 读回核对。
 * [POS]: 安装包的溯源记录；随应用代码进 asar，与实际产物逐项比对；完整性保障取决于目标平台。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { dirname, join } from 'node:path'
import { runGit } from './release-gate.mjs'
import { targetGoToolchain, pinnedRustChannel } from './toolchains.mjs'

import { desktopDirectory } from './package-config.mjs'
import { archivePath } from './asar-path.mjs'

/** 相对 apps/desktop 的位置；out/** 随 files 进 app.asar */
export const BUILD_INFO_FILE = 'out/build-info.json'

/** 这次构建的来历：提交、tag、是谁在哪里用什么工具链编的 */
export function collectBuildInfo({ project, target, version, release, env = process.env, git = runGit, now = new Date() }) {
  const load = createRequire(join(desktopDirectory(project, target), 'package.json'))
  const dependency = name => JSON.parse(readFileSync(load.resolve(`${name}/package.json`), 'utf8')).version
  const tags = git(project, ['tag', '--points-at', 'HEAD']).split('\n').filter(Boolean)
  const ci = env.GITHUB_ACTIONS === 'true'
  return {
    version,
    commit: git(project, ['rev-parse', 'HEAD']),
    tag: tags.find(tag => tag === `v${version}`) ?? tags[0] ?? null,
    dirty: git(project, ['status', '--porcelain']) !== '',
    release: Boolean(release),
    builder: ci ? 'github-actions' : 'local',
    ...(ci && env.GITHUB_RUN_ID ? { workflowRun: `${env.GITHUB_SERVER_URL ?? 'https://github.com'}/${env.GITHUB_REPOSITORY}/actions/runs/${env.GITHUB_RUN_ID}` } : {}),
    target: { os: target.os, arch: target.arch, ...(target.flavor ? { flavor: target.flavor } : {}) },
    toolchains: {
      node: process.version,
      go: targetGoToolchain(project, target),
      rust: target.flavor === 'win7' ? JSON.parse(readFileSync(join(project, 'build/toolchains/office-win7.lock.json'), 'utf8')).channel : pinnedRustChannel(project),
      electron: dependency('electron'),
      electronBuilder: dependency('electron-builder'),
    },
    builtAt: now.toISOString(),
  }
}

export function writeBuildInfo(project, info) {
  const file = join(desktopDirectory(project, info.target), BUILD_INFO_FILE)
  mkdirSync(dirname(file), { recursive: true })
  writeFileSync(file, JSON.stringify(info, null, 2) + '\n')
  return file
}

/** 从产物的 app.asar 里读回构建信息 */
export function readPackagedBuildInfo(resources) {
  const load = createRequire(new URL('../apps/desktop/package.json', import.meta.url))
  const { extractFile } = load('@electron/asar')
  // 经过 archivePath：asar 在 Windows 上按 path.sep 拆路径，正斜杠的深层路径查不到
  return JSON.parse(extractFile(join(resources, 'app.asar'), archivePath(BUILD_INFO_FILE)).toString('utf8'))
}

/** 产物里的构建信息必须就是这次写进去的；版本、提交或目标对不上就是拷错了产物 */
export function buildInfoProblems(actual, expected) {
  const problems = []
  for (const key of ['version', 'commit']) {
    if (actual?.[key] !== expected[key]) problems.push(`build-info 的 ${key} 是 ${actual?.[key]}，期望 ${expected[key]}`)
  }
  if (actual?.target?.flavor !== expected.target.flavor || actual?.target?.os !== expected.target.os || actual?.target?.arch !== expected.target.arch) {
    problems.push(`build-info 的目标是 ${actual?.target?.os}-${actual?.target?.arch}，期望 ${expected.target.os}-${expected.target.arch}`)
  }
  return problems
}
