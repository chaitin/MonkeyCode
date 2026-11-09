/**
 * [INPUT]: 文件原文、文件类型及主题，按需复用 Markdown 的 Shiki 单例。
 * [OUTPUT]: 逐行语法 token；未知类型、超限或加载失败时返回 null，读取器保留原文。
 * [POS]: FileSource 的异步语法层；不修改文本，不解析 HTML，不新建高亮引擎。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
import type { SupportedLanguages } from 'stream-diffs/pierre'
import { fileType } from '@/shared/file-type'

export type FileToken = { content: string; color?: string; fontStyle?: number }
export async function highlightFile(content: string, path: string, dark: boolean): Promise<FileToken[][] | null> {
  const { language } = fileType(path)
  if (!language || content.length > 200_000 || content.split('\n').length > 10_000) return null
  try {
    const { getSharedHighlighter } = await import('stream-diffs/pierre')
    const theme = dark ? 'github-dark' : 'github-light'
    const lang = language as SupportedLanguages
    const highlighter = await getSharedHighlighter({ themes: [theme], langs: [lang] })
    return highlighter.codeToTokens(content, { lang, theme }).tokens
  } catch {
    return null
  }
}
