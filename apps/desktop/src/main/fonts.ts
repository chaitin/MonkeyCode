/**
 * [INPUT]: 依赖系统字体命令；Windows 使用 PowerShell 2.0 与 System.Drawing。
 * [OUTPUT]: 提供 macOS 字体报告解析与去重、排序后的系统字体列表。
 * [POS]: 主进程字体枚举边界；缓存结果，枚举失败时返回空列表。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
import { execFile } from 'node:child_process'
import { promisify } from 'node:util'

const run = promisify(execFile)
let cachedFonts: string[] | undefined

interface MacTypeface { family?: unknown; enabled?: unknown }
interface MacFont { enabled?: unknown; typefaces?: MacTypeface[] }
interface MacFontReport { SPFontsDataType?: MacFont[] }

export function parseMacFonts(output: string): string[] {
  const report = JSON.parse(output) as MacFontReport
  return (report.SPFontsDataType ?? []).flatMap(font => font.enabled === 'no' ? [] : (font.typefaces ?? []))
    .filter(face => face.enabled !== 'no' && typeof face.family === 'string')
    .map(face => (face.family as string).trim())
    .filter(Boolean)
}

function parseFontConfig(output: string): string[] {
  return output.split(/[,\n]/).map(value => value.trim()).filter(Boolean)
}

async function loadSystemFonts(): Promise<string[]> {
  if (process.platform === 'darwin') {
    const { stdout } = await run('/usr/sbin/system_profiler', ['SPFontsDataType', '-json', '-detailLevel', 'mini'], { maxBuffer: 32 * 1024 * 1024 })
    return parseMacFonts(stdout)
  }
  if (process.platform === 'win32') {
    const script = 'Add-Type -AssemblyName System.Drawing; (New-Object System.Drawing.Text.InstalledFontCollection).Families | ForEach-Object { $_.Name }'
    const { stdout } = await run('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', script], { maxBuffer: 8 * 1024 * 1024 })
    return stdout.split(/\r?\n/).map(value => value.trim()).filter(Boolean)
  }
  const { stdout } = await run('fc-list', [':', 'family'], { maxBuffer: 16 * 1024 * 1024 })
  return parseFontConfig(stdout)
}

export async function listSystemFonts(): Promise<string[]> {
  if (cachedFonts) return cachedFonts
  try {
    const fonts = await loadSystemFonts()
    cachedFonts = [...new Set(fonts)].sort((a, b) => a.localeCompare(b))
  } catch {
    // 最小 Linux 安装可能没有 fontconfig，返回空列表以保留编辑器可用性。
    cachedFonts = []
  }
  return cachedFonts
}
