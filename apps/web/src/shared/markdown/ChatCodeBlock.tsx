import { useContext } from 'react'
import { CodeBlockNode, languageMap, resolveLanguageId, type CodeBlockNodeProps } from 'markstream-react'
import { CodeSnippet } from '@/shared/ui/CodeSnippet'
import { CODE_BLOCK_OPTIONS } from './CodeBlock'
import { MarkdownFileContext } from './MarkdownFile'
import { MarkdownFileBlock } from './MarkdownFileBlock'
import { fileBlockCandidates } from './file-reference'

/** 聊天正文与技能详情共用；文件、思考过程和历史摘要沿用原有渲染。 */
export function ChatCodeBlock(props: CodeBlockNodeProps) {
  const files = useContext(MarkdownFileContext)
  const { node, loading } = props
  const code = loading ? node.code : node.code.replace(/\n$/, '')
  if (node.diff && !loading) return <CodeBlockNode {...props} node={{ ...node, code }} />
  const lang = resolveLanguageId(node.language)
  const paths = files && !loading && !node.diff ? fileBlockCandidates(code, node.language, files.paths) : null
  const block = <CodeSnippet code={code} language={lang} title={node.language && (languageMap[lang] || node.language)} loading={loading}
    compact={code.trimEnd().split('\n').length <= 3} maxHeight={props.codeBlockOptions?.maxHeight ?? CODE_BLOCK_OPTIONS.maxHeight} />
  return <div className="markdown-chat-code-block">{paths ? <MarkdownFileBlock rows={paths} fallback={block} /> : block}</div>
}
