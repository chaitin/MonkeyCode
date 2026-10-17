/**
 * [INPUT]: 依赖已校验的打包目标与应用元数据。
 * [OUTPUT]: 提供宿主目录、产物命名与更新平台标识。
 * [POS]: 打包 flavor 的路径边界；默认目标保持现代版路径。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
import { join } from 'node:path'

export const desktopDirectory = (project, target = {}) => join(project, target.flavor === 'win7' ? 'apps/desktop-win7' : 'apps/desktop')
export const artifactPlatform = target => target.flavor === 'win7' ? 'win7' : target.os
export const updateBase = (env, target) => target.flavor === 'win7' ? env.MONKEYAI_WIN7_UPDATE_BASE_URL : env.MONKEYAI_UPDATE_BASE_URL
export function artifactPrefixes(pkg, target) {
  const aliases = target.arch === 'x64' ? ['x64', 'x86_64', 'amd64'] : ['arm64', 'aarch64']
  const suffix = target.unsigned ? '-unsigned' : ''
  return aliases.map(arch => `${target.flavor === 'win7' ? 'MonkeyAI' : pkg.productName}-${pkg.version}-${artifactPlatform(target)}-${arch}${suffix}.`)
}
