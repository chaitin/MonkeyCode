/**
 * [INPUT]: 依赖系统 GNU tar、待解压归档与已存在的目标目录。
 * [OUTPUT]: 提供 extractArchive：在目标目录内以相对路径调用 tar，可只取指定成员、跳过符号链接。
 * [POS]: Win7 构建脚本共用的解包助手；Windows 上盘符不能出现在 tar 的参数里，也不能创建符号链接。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
import { execFileSync } from 'node:child_process'
import { copyFileSync } from 'node:fs'
import { basename, join } from 'node:path'

/**
 * Windows 的 GNU tar 会把含冒号的参数当成 `host:path` 的远程归档。
 * `TAR_OPTIONS=--force-local` 只覆盖 `-f`，救不了 `-C`：实测 tar 1.35 下
 * `tar -xzf C:\...\a.tgz -C C:\...\dest` 即使带 --force-local 也报
 * `C\:\\...\\dest: Cannot open`。把归档复制进目标目录、用 cwd 加纯相对名调用，
 * 参数里就不会再出现盘符，也不用再依赖 TAR_OPTIONS。
 */

/**
 * 归档里的符号链接成员。Windows 上创建符号链接需要 SeCreateSymbolicLinkPrivilege，
 * 自托管 runner 默认没有：ripgrep 源码里的 `HomebrewFormula -> pkg/brew` 会让整个解包失败
 * （`Cannot create symlink to 'pkg/brew'`）。这些链接对编译没有用处，解包时排除掉。
 * 用 `tar -tvzf` 的列表判断类型，不靠文件名。GNU tar 与 bsdtar 的列数不同，
 * 所以先按 GNU 的固定列取名字，取不到再退回「箭头前的最后一个词」。
 */
export function symlinkMembers(archive) {
  const listing = execFileSync('tar', ['-tvzf', archive], { encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 })
  const members = []
  for (const raw of listing.split('\n')) {
    const line = raw.replace(/\r$/, '')
    if (!line.startsWith('l')) continue
    const arrow = line.indexOf(' -> ')
    if (arrow < 0) continue
    const left = line.slice(0, arrow)
    // GNU tar：mode owner/group size date time name（日期与时间之后的整段都是名字）
    const gnu = /^\S+\s+\S+\s+\d+\s+\S+\s+\S+\s+(.+)$/.exec(left)
    const name = gnu ? gnu[1] : left.trim().split(/\s+/).pop()
    if (name) members.push(name)
  }
  return members
}

export function extractArchive(archive, destination, { members = [], skipSymlinks = false } = {}) {
  const name = basename(archive)
  const copied = join(destination, name)
  copyFileSync(archive, copied)
  const options = skipSymlinks ? symlinkMembers(copied).map(member => `--exclude=${member}`) : []
  execFileSync('tar', [...options, '-xzf', name, ...members], { cwd: destination, stdio: 'inherit' })
}
