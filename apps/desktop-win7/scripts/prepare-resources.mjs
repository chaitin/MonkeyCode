/**
 * [INPUT]: 依赖同一 worktree 的现代版静态图标资源。
 * [OUTPUT]: 复制静态图标、可选字体并生成 NSIS 探针，不改写现代版二进制。
 * [POS]: 构建资源准备；各宿主输出目录保持独立。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
import { cpSync, mkdirSync, existsSync, readFileSync, writeFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { join } from 'node:path'

const source = fileURLToPath(new URL('../../desktop/resources/', import.meta.url))
const target = fileURLToPath(new URL('../resources/', import.meta.url))
mkdirSync(target, { recursive: true })
for (const name of ['tray', 'icon.png', ...(existsSync(join(source, 'fonts')) ? ['fonts'] : [])]) cpSync(join(source, name), join(target, name), { recursive: true })

// 将 PS2 探针编码进 NSIS，避免路径编码和临时脚本替换。
const probe = readFileSync(new URL('../build/powershell-probe.ps1', import.meta.url), 'utf8') + '\nInvoke-MonkeyAiPowerShellProbe\n'
mkdirSync(join(target, 'installer'), { recursive: true })
writeFileSync(join(target, 'installer/powershell-probe.nsh'), `!define MONKEYAI_POWERSHELL_PROBE "${Buffer.from(probe, 'utf16le').toString('base64')}"\n`)
