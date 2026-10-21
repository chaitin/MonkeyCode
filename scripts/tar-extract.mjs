/**
 * [INPUT]: 依赖系统 tar（Linux/macOS 用 GNU tar 或 bsdtar，Windows 用 System32 的 bsdtar）、待解压归档与已存在的目标目录。
 * [OUTPUT]: 提供 extractArchive：在目标目录内以相对路径调用 tar，可只取指定成员、排除指定成员。
 * [POS]: Win7 构建脚本共用的解包助手；Windows 上盘符不能出现在 tar 的参数里，zip 必须交给 bsdtar。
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
 *
 * exclude 用于跳过解不开或没有用的成员：Windows runner 默认没有创建符号链接的权限，
 * ripgrep 源码里的 `HomebrewFormula -> pkg/brew` 会让整次解包失败（`Cannot create symlink`）。
 */

/**
 * Windows 自带的 bsdtar（libarchive）。不要用 PATH 里的 `tar`：Git for Windows 会先命中
 * GNU tar，它不支持 zip。bsdtar 自动识别 gzip/zip，所以 zip 也能走同一条相对路径调用。
 */
export function windowsBsdtar(environment = process.env) {
  return join(environment.SystemRoot || 'C:\\Windows', 'System32', 'tar.exe').replaceAll('/', '\\')
}

export function extractArchive(archive, destination, { members = [], exclude = [], command = 'tar', gzip = true } = {}) {
  const name = basename(archive)
  copyFileSync(archive, join(destination, name))
  const options = exclude.map(member => `--exclude=${member}`)
  // -xzf 只认 gzip；zip 用 -xf 让 bsdtar 自己判断格式
  execFileSync(command, [...options, gzip ? '-xzf' : '-xf', name, ...members], { cwd: destination, stdio: 'inherit' })
}
