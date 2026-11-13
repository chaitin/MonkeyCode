/**
 * [INPUT]: Markdown 链接、行内代码、纯路径代码块及会话已记录的文件路径。
 * [OUTPUT]: 文件候选、独立行列位置、共享验证回退和实际路径显示名称；歧义文件名的存在性由 runtime 决定。
 * [POS]: Markdown 文件引用纯函数；显式链接目标优先于显示名称。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
import type { WorkspaceReference } from '@monkeyai/protocol'
import { workspaceAbsolutePath } from '../workspace-path.ts'

export interface FilePosition { line: number; column?: number }
export interface FileCandidate { path: string; position?: FilePosition; fallbackPath?: string }
export async function resolveCandidate(files: { resolve(path: string, refresh?: boolean): Promise<WorkspaceReference> }, candidate: FileCandidate, refresh?: boolean) {
  const result = await files.resolve(candidate.path, refresh)
  return result.status === 'missing' && candidate.fallbackPath ? files.resolve(candidate.fallbackPath, refresh) : result
}

export function fileReferenceLabel(candidate: FileCandidate, path: string, workspace: string): string {
  if (path === '.') return workspace
  if (path.startsWith('@temporary/')) path = workspaceAbsolutePath(path, '')
  const position = candidate.position
  return path + (position ? `:${position.line}${position.column ? `:${position.column}` : ''}` : '')
}

const SCHEME = /^[a-z][a-z\d+.-]*:/i
const WINDOWS = /^[a-z]:[\\/]/i
const utf8 = new TextEncoder()
const FILE_NAME = /(?:\.[a-z\d][a-z\d+_-]{0,15}|(?:^|\/)(?:Dockerfile|Makefile|README|LICENSE|CHANGELOG|Gemfile)|(?:^|\/)\.[\w-]+)$/i
const ROOTED = /^(?:\/|~[\\/]|\.{1,2}[\\/]|[a-z]:[\\/]|\\\\|file:)/i
const COMMAND = /^(?:cat|cd|ls|pwd|open|code|echo|printf|find|rg|grep|git|npm|pnpm|yarn|bun|node|python[\d.]*|pip[\d.]*|uv|go|cargo|rustc|java|javac|sh|bash|zsh|powershell|pwsh|cmd|curl|wget|rm|mv|cp|mkdir|touch|sudo|env)\s/i
const DOTFILE = /^\.(?:env(?:\.[\w-]+)?|gitignore|gitattributes|npmrc|yarnrc|editorconfig|eslintrc|prettierrc)$/i
const VARIABLE_ROOT = /^(?:\$(?:[a-z_]\w*|\{[^}]+\})|%[a-z_][a-z\d_()]*%)(?:[\\/]|$)/i

export function fileCandidate(raw: string, inline = false, knownPaths: readonly string[] = [], directory = false): FileCandidate | null {
  let path = raw.trim()
  if (!path || path.length > 4096 || /[\0\r\n\t]/.test(path)) return null
  if (!inline && (path.startsWith('#') || path.startsWith('//'))) return null
  // Markdown destinations use URL escaping; inline code is a literal file name.
  let position: FilePosition | undefined
  let fallbackPath: string | undefined
  const location = path.match(/(?::([1-9]\d*)(?::([1-9]\d*))?|#L([1-9]\d*)(?:C([1-9]\d*)|(?:-L?[1-9]\d*))?)$/i)
  if (location) {
    const line = Number(location[1] ?? location[3]), column = location[2] ?? location[4]
    if (!Number.isSafeInteger(line) || (column && !Number.isSafeInteger(Number(column)))) return null
    position = { line, ...(column ? { column: Number(column) } : {}) }
    path = path.slice(0, location.index)
  }
  if (!inline) {
    if (!/^file:/i.test(path)) path = path.split(/[?#]/, 1)[0] ?? ''
    // Keep file: URIs encoded so the execution device can distinguish literal #/? from URI suffixes.
    if (!/^file:/i.test(path)) { try { path = decodeURIComponent(path) } catch { return null } }
  }
  if (!path || /[\0\r\n\t]/.test(path)) return null
  if (SCHEME.test(path) && !WINDOWS.test(path) && !/^file:/i.test(path)) return null
  if (inline) {
    const syntax = path.replace(/^\\\\[?.]\\/, '')
    // Brackets, dollar signs and percent escapes also occur in real route files and file URIs.
    // Ambiguous names reach the runtime as literals; they are never expanded as shell patterns.
    if (/[|;&<>`*?\u2500-\u257f]/.test(syntax) || VARIABLE_ROOT.test(syntax) || COMMAND.test(syntax) || /\s--?\w/.test(syntax)) return null
    // Ignore URI/volume prefixes when rejecting obvious PATH lists; timestamps may contain literal colons.
    const withoutPrefix = syntax.replace(/^file:(?:\/\/[^/]*)?\/?/i, '').replace(/^[a-z]:[\\/]/i, '')
    if (/:(?:[\\/]|~[\\/]|\.{1,2}[\\/]|[a-z]:[\\/]|$)/i.test(withoutPrefix)) return null
    const separator = path.search(/[\\/]/), whitespace = path.search(/\s/)
    if (separator >= 0 && whitespace >= 0 && whitespace < separator) return null
    if (separator < 0) {
      // Try the literal workspace-root path first. Only a unique recorded file can be a fallback.
      const matches = [...new Set(knownPaths.filter(value => value.split(/[\\/]/).at(-1) === path))]
      if (!matches.length && !(path.startsWith('.') ? DOTFILE.test(path) : FILE_NAME.test(path))) return null
      if (matches.length === 1 && matches[0] !== path && utf8.encode(matches[0]).byteLength <= 4096) fallbackPath = matches[0]
    } else if (!directory && !ROOTED.test(path) && !/[\\/]$/.test(path) && !FILE_NAME.test(path.replaceAll('\\', '/'))) return null
  }
  return utf8.encode(path).byteLength <= 4096 ? { path, ...(position ? { position } : {}), ...(fallbackPath ? { fallbackPath } : {}) } : null
}

/** Only whole plaintext blocks consisting of paths qualify; program code, commands and directory trees stay code. */
export function fileBlockCandidates(code: string, language: string | undefined, knownPaths: readonly string[] = []): { text: string; candidate: FileCandidate | null }[] | null {
  if (!['', 'text', 'txt', 'plain', 'plaintext'].includes((language ?? '').toLowerCase())) return null
  const lines = code.split('\n')
  if (lines.length > 32) return null
  const rows = lines.map(text => ({ text, candidate: text.trim() ? fileCandidate(text, true, knownPaths, true) : null }))
  return rows.some(row => row.candidate) && rows.every(row => !row.text.trim() || row.candidate) ? rows : null
}
