/** Lazy shared Shiki instance; oversize and unknown inputs remain selectable plain text. */
import type { SupportedLanguages } from 'stream-diffs/pierre'
export type FileToken = { content: string; color?: string }
export async function highlightCode(content: string, language: string | undefined, dark: boolean): Promise<FileToken[][] | null> {
  if (!language || /^(?:text|plaintext|plain|txt)$/i.test(language) || content.length > 200_000 || content.split('\n').length > 10_000) return null
  try {
    const { getSharedHighlighter } = await import('stream-diffs/pierre')
    const theme = dark ? 'github-dark' : 'github-light'
    const lang = language as SupportedLanguages
    const highlighter = await getSharedHighlighter({ themes: [theme], langs: [lang] })
    return highlighter.codeToTokens(content, { lang, theme }).tokens
  } catch { return null }
}
