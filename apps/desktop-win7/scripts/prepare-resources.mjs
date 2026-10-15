/**
 * [INPUT]: 依赖同一 worktree 的现代版静态图标资源。
 * [OUTPUT]: 复制 Win7 开发宿主所需图标，不复制或改写现代版二进制。
 * [POS]: 构建资源准备；各宿主输出目录保持独立。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
import { cpSync, mkdirSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { join } from 'node:path'

const source = fileURLToPath(new URL('../../desktop/resources/', import.meta.url))
const target = fileURLToPath(new URL('../resources/', import.meta.url))
mkdirSync(target, { recursive: true })
for (const name of ['tray', 'icon.png']) cpSync(join(source, name), join(target, name), { recursive: true })
