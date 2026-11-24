/** 文件正文选区。行、列均从 1 起，列按 Unicode 码点计，结束位置不包含在内。 */
export interface SourceSelection {
  path: string
  startLine: number
  startColumn: number
  endLine: number
  endColumn: number
  text?: string
  sha256?: string
}

export const MAX_SOURCE_SELECTIONS = 8
export const INLINE_SELECTION_CHARS = 4096
export function isSourceSelection(value: unknown): value is SourceSelection {
  if (!value || typeof value !== 'object') return false
  const s = value as SourceSelection
  return typeof s.path === 'string' && !!s.path && s.path.length <= 4096 && !/[\x00-\x1f\\:]/u.test(s.path) && !s.path.startsWith('@temporary/')
    && s.path.split('/').every(p => p && p !== '.' && p !== '..')
    && [s.startLine, s.startColumn, s.endLine, s.endColumn].every(n => Number.isSafeInteger(n) && n >= 1)
    && (s.startLine < s.endLine || s.startLine === s.endLine && s.startColumn < s.endColumn)
    && (s.text === undefined ? typeof s.sha256 === 'string' && /^[a-f0-9]{64}$/.test(s.sha256)
      : s.sha256 === undefined && typeof s.text === 'string' && !!s.text && Array.from(s.text).length <= INLINE_SELECTION_CHARS)
}

export const selectionLabel = (s: SourceSelection) => `${s.path}:${s.startLine}:${s.startColumn}–${s.endLine}:${s.endColumn}`
