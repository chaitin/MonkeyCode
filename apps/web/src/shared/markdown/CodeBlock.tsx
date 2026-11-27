/** Markdown fences: retain verified path lists and structured comparisons. */
import { createContext, useContext } from 'react'
import { CodeBlockNode, languageMap, resolveLanguageId, type CodeBlockNodeProps, type CodeBlockOptions } from 'markstream-react'
import { CodeSnippet } from '@/shared/ui/CodeSnippet'
import { MarkdownFileContext } from './MarkdownFile'
import { MarkdownFileBlock } from './MarkdownFileBlock'
import { fileBlockCandidates } from './file-reference'

export const CODE_BLOCK_OPTIONS = { fontSize: 14, lineHeight: 22, fontFamily: 'var(--font-mono)', padding: 8, maxHeight: 480, overflow: 'scroll' } satisfies CodeBlockOptions
export const CompactCodeBlocksContext = createContext(false)

export function StreamingCodeBlock(props: CodeBlockNodeProps) {
  const chat = useContext(CompactCodeBlocksContext), files = useContext(MarkdownFileContext)
  const { node, loading } = props
  // 只去掉闭合围栏带来的一个换行，正文中的空行保留。
  const code = loading ? node.code : node.code.replace(/\n$/, '')
  if (node.diff && !loading) return <CodeBlockNode {...props} node={{ ...node, code }} />
  const lang = resolveLanguageId(node.language)
  const paths = files && !loading && !node.diff ? fileBlockCandidates(code, node.language, files.paths) : null
  const block = <CodeSnippet code={code} language={lang} title={node.language && (languageMap[lang] || node.language)} loading={loading}
    compact={chat && code.trimEnd().split('\n').length <= 3} maxHeight={props.codeBlockOptions?.maxHeight ?? CODE_BLOCK_OPTIONS.maxHeight} />
  return <div className="markdown-code-block">{paths ? <MarkdownFileBlock rows={paths} fallback={block} /> : block}</div>
}
