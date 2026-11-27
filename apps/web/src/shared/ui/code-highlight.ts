/** 仅返回着色结果；调用方分别保留自己的布局和工具栏。 */
import type { SupportedLanguages } from 'stream-diffs/pierre'
import { syntaxLabels } from './chat-syntax-labels'
export type FileToken = { content: string; color?: string }
export type CodeSyntax = { status: 'plain' | 'large' | 'ready' | 'backup' | 'failed'; tokens: FileToken[][] | null }
export async function highlightCode(content: string, label: string | undefined, dark: boolean): Promise<CodeSyntax> {
  const language = label?.trim().toLowerCase()
  if (!language || !syntaxLabels.has(language)) return { status: 'plain', tokens: null }
  if (content.length > 200_000 || content.split('\n', 10_001).length > 10_000) return { status: 'large', tokens: null }
  try {
    const { getSharedHighlighter } = await import('stream-diffs/pierre')
    const theme = dark ? 'github-dark' : 'github-light'
    const lang = language as SupportedLanguages
    const highlighter = await getSharedHighlighter({ themes: [theme], langs: [lang] })
    return { status: 'ready', tokens: highlighter.codeToTokens(content, { lang, theme }).tokens }
  } catch {
    try {
      const { backupTokens } = await import('./code-syntax-backup')
      const tokens = backupTokens(content, language, dark)
      if (tokens) return { status: 'backup', tokens }
    } catch { /* 两种资源都不可用时，保留原文并允许重试。 */ }
    return { status: 'failed', tokens: null }
  }
}
