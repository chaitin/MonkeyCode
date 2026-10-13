/**
 * [INPUT]: 依赖js-yaml 的 JSON_SCHEMA 与原始 Markdown 文本。
 * [OUTPUT]: 提供markdownFrontmatter，分离文首 YAML 映射并识别 marp 标记。
 * [POS]: workspace 文档解析；供 MarkdownPreview 选择渲染路径。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
import { load, JSON_SCHEMA } from 'js-yaml'

/** 只识别文档开头的 YAML 映射，正文中的分隔线和 Setext 标题仍交给 Markdown。 */
export function markdownFrontmatter(text: string): { body: string; frontmatter?: string; marp: boolean } {
  const match = /^(?:\uFEFF)?---[\t ]*\r?\n([\s\S]*?)^(?:---|\.\.\.)[\t ]*(?:\r?\n|$)/m.exec(text)
  if (!match || match.index !== 0) return { body: text, marp: false }
  const frontmatter = match[1].replace(/\r?\n$/, '')
  let metadata: unknown
  try {
    metadata = load(frontmatter, { schema: JSON_SCHEMA })
  } catch {
    // 有字段但 YAML 损坏时仍保留原文，不把配置误排成大标题，也不启用 Marp。
    if (!/^[\w-]+\s*:/m.test(frontmatter)) return { body: text, marp: false }
    return { body: text.slice(match[0].length), frontmatter, marp: false }
  }
  if (!metadata || typeof metadata !== 'object' || Array.isArray(metadata)) return { body: text, marp: false }
  return { body: text.slice(match[0].length), frontmatter, marp: (metadata as Record<string, unknown>).marp === true }
}
