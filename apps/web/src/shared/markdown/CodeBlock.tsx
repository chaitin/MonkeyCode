/**
 * [INPUT]: Markdown 代码节点、流式状态、文件验证通道与代码显示选项。
 * [OUTPUT]: 流式纯文本、闭合后高亮；按实际内容高度提供展开入口，纯路径文本块提供已验证的点击入口。
 * [POS]: Markdown 代码块分流，程序代码和命令保持原有展示。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
import { createContext, useContext, useEffect, useRef, useState } from 'react'
import { CodeBlockNode, PreCodeNode, getLanguageIcon, languageMap, resolveLanguageId, type CodeBlockNodeProps, type CodeBlockOptions } from 'markstream-react'
import { cn } from '@monkeyai/ui/lib/utils'
import { MarkdownFileContext } from './MarkdownFile'
import { MarkdownFileBlock } from './MarkdownFileBlock'
import { fileBlockCandidates } from './file-reference'

// markstream-react 内置的 CodeBlockNode 在流式期间会把每个 chunk 都交给 stream-diffs 的静态 File 面板，
// 等于每来一个 chunk 就用 shiki 重新渲染整块（CPU 随代码长度二次方增长）。
// 这里把两个阶段拆开：围栏未闭合时只渲染纯文本；闭合（或消息结束）后再交给内置组件高亮一次。

// 流式纯文本和完成后的高亮共用字体与行距，避免切换时跳动。
export const CODE_BLOCK_OPTIONS = {
  // 库要的是数字，读不了 CSS 变量：14 对应字号档里的 --text-sm
  fontSize: 14,
  lineHeight: 22,
  fontFamily: 'var(--font-mono)',
  padding: 8,
  maxHeight: 480,
  overflow: 'scroll',
} satisfies CodeBlockOptions

const PRE_STYLE = {
  fontSize: CODE_BLOCK_OPTIONS.fontSize,
  lineHeight: `${CODE_BLOCK_OPTIONS.lineHeight}px`,
  fontFamily: CODE_BLOCK_OPTIONS.fontFamily,
} as React.CSSProperties

export const CompactCodeBlocksContext = createContext(false)

function displayLanguage(lang: string): string {
  if (!lang) return languageMap[''] || 'Plain Text'
  return languageMap[lang] || lang.charAt(0).toUpperCase() + lang.slice(1)
}

export function StreamingCodeBlock(props: CodeBlockNodeProps) {
  const compactEnabled = useContext(CompactCodeBlocksContext)
  const files = useContext(MarkdownFileContext)
  const container = useRef<HTMLDivElement>(null)
  const [canExpand, setCanExpand] = useState(false)
  // 闭合围栏解析出的 code 带着结束行的换行（"a\nb\n"），高亮面板会把它画成多出来的空行；
  // 未闭合时没有这个换行，素文本也不画它。只去掉这一个换行，内容里真正的空行保留，
  // 否则高亮完成时块会长高一行，滚到底的视图跟着跳一下。
  const code = (props.node.code ?? '').replace(/\n$/, '')
  const node = code === props.node.code ? props.node : { ...props.node, code }
  const compact = compactEnabled && !node.diff && code.trimEnd().split('\n').length <= 3
  const options = props.codeBlockOptions ?? CODE_BLOCK_OPTIONS
  const padding = compact ? 4 : (options.padding ?? CODE_BLOCK_OPTIONS.padding)
  const maxHeight = options.maxHeight ?? CODE_BLOCK_OPTIONS.maxHeight
  useEffect(() => {
    const root = container.current
    if (!root || props.loading) return
    const measure = () => {
      const content = root.querySelector<HTMLElement>('.stream-diffs-shell, pre[data-markstream-pre="1"]')
      if (content) setCanExpand(content.scrollHeight > maxHeight)
    }
    const resize = new ResizeObserver(measure)
    const observe = () => {
      resize.disconnect()
      root.querySelectorAll('.stream-diffs-shell, pre[data-markstream-pre="1"]').forEach(element => resize.observe(element))
      measure()
    }
    // 高亮异步替换纯文本占位；两种内容层都要重新订阅实际尺寸。
    const mutations = new MutationObserver(observe)
    mutations.observe(root, { childList: true, subtree: true })
    observe()
    return () => { mutations.disconnect(); resize.disconnect() }
  }, [props.loading, code, maxHeight])
  const lang = resolveLanguageId(node.language)
  const paths = files && !props.loading && !node.diff ? fileBlockCandidates(code, node.language, files.paths) : null
  const highlighted = <CodeBlockNode {...props} node={node} showExpandButton={props.showExpandButton !== false && canExpand} codeBlockOptions={compact ? { ...options, padding } : options} />
  return (
    <div ref={container} className="markdown-code-block" data-compact={compact || undefined}>
      {paths ? <MarkdownFileBlock rows={paths} fallback={highlighted} /> : !props.loading ? highlighted : (
        <div className={cn('code-block-container my-4 overflow-hidden rounded-lg border shadow-sm is-rendering', props.isDark && 'is-dark')}>
          <div className="code-block-header">
            <div className="code-header-main">
              {/* 图标来自 markstream 内置资源，和内置头部保持一致 */}
              <span className="icon-slot h-4 w-4 flex-shrink-0" dangerouslySetInnerHTML={{ __html: getLanguageIcon(lang) }} />
              <div className="code-header-copy min-w-0">
                <div className="code-header-title truncate">{displayLanguage(lang)}</div>
              </div>
            </div>
          </div>
          <div className="code-block-body">
            <PreCodeNode
              className="code-fallback-plain m-0"
              node={node}
              showLineNumbers
              style={{ ...PRE_STYLE, paddingTop: padding, paddingBottom: padding, '--markstream-pre-line-number-top': `${padding}px` } as React.CSSProperties}
            />
          </div>
        </div>
      )}
    </div>
  )
}
