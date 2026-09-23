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
    const script = '[System.Drawing.Text.InstalledFontCollection]::new().Families.Name'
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
    // A minimal Linux installation may not include fontconfig; keep the editor usable.
    cachedFonts = []
  }
  return cachedFonts
}
