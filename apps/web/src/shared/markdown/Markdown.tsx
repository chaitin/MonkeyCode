import { memo, useCallback, useId, type MouseEvent } from 'react'
import MarkdownRender, { setCustomComponents, type NodeRendererCodeBlockProps, type NodeRendererProps } from 'markstream-react'
import { cn } from '@monkeyai/ui/lib/utils'
import { host } from '@/services/host'
import { useIsDark } from '@/shared/theme/ThemeProvider'
import { CODE_BLOCK_OPTIONS, StreamingCodeBlock } from './CodeBlock'
import { MarkdownList } from './List'
import { MermaidBlock } from './MermaidBlock'

// 模型输出与资源详情的 Markdown 渲染；用户消息和工具输出保持纯文本。
// markstream-react 流式期间只重解析追加的尾部；代码块由 StreamingCodeBlock 接管：
// 未闭合时纯文本，闭合后高亮一次，不会像 @streamdown/code 那样每个 chunk 重新分词并缓存。

/** 本应用的组件注册命名空间，MarkdownRender 通过 customId 取用 */
const CUSTOM_ID = 'monkeyai'
setCustomComponents(CUSTOM_ID, { code_block: StreamingCodeBlock, list: MarkdownList, mermaid: MermaidBlock })

/** 代码块 shiki 主题，顺序固定为 [dark, light] */
const CODE_THEMES = ['github-dark', 'github-light'] as const

type MarkdownIt = Parameters<NonNullable<NodeRendererProps['customMarkdownIt']>>[0]
interface InlineState {
  src: string
  pos: number
  push(type: string, tag: string, nesting: number): { content: string; markup: string; raw?: string; loading?: boolean }
}
type InlineRule = (state: InlineState, silent: boolean) => boolean

function isEscaped(src: string, index: number): boolean {
  let backslashes = 0
  while (index > 0 && src[--index] === '\\') backslashes++
  return backslashes % 2 === 1
}

// 支持 $...$、\(...\) 和行内 $$...$$；块级公式仍交给原来的块规则。
// 单 $ 的内容不能以空白起止，结束符后不能紧接变量名或数字，避免吃掉 $HOME/$PATH、$5 到 $10。
// 独立实现以保证成功匹配后一定推进位置，绕开内置行内规则的状态问题。
const inlineMath: InlineRule = (state, silent) => {
  const { src, pos } = state
  const ch = src.charCodeAt(pos)
  let open: string
  let close: string
  if (ch === 0x5c && src.charCodeAt(pos + 1) === 0x28 && src.charCodeAt(pos - 1) !== 0x5c) {
    open = '\\('
    close = '\\)'
  } else if (ch === 0x24 && !isEscaped(src, pos)) {
    open = src.charCodeAt(pos + 1) === 0x24 ? '$$' : '$'
    close = open
  } else {
    return false
  }
  const startPos = pos + open.length
  if (open === '$' && (!src[startPos] || /\s/.test(src[startPos]))) return false
  let endPos = src.indexOf(close, startPos)
  while (endPos >= 0 && isEscaped(src, endPos)) endPos = src.indexOf(close, endPos + 1)
  if (endPos < 0) return false
  if (open === '$' && (/\s/.test(src[endPos - 1]) || /[a-zA-Z0-9_]/.test(src[endPos + 1] ?? ''))) return false
  const content = src.slice(startPos, endPos)
  if (!content.trim()) return false
  if (!silent) {
    const token = state.push('math_inline', 'math', 0)
    token.content = content
    token.markup = open === '\\(' ? '\\(\\)' : open
    token.raw = open + content + close
    token.loading = false
  }
  state.pos = endPos + close.length
  return true
}

function configureMath(md: MarkdownIt): MarkdownIt {
  const ruler = md.inline.ruler as unknown as { at(name: string, fn: InlineRule): void }
  ruler.at('math', inlineMath)
  return md
}


// 只留复制和折叠；HTML 预览沙箱和字号按钮对 agent 对话没意义
const codeBlockProps: NodeRendererCodeBlockProps = {
  showPreviewButton: false,
  showFontSizeButtons: false,
  showCollapseButton: true,
  showTooltips: false,
}

interface MarkdownProps {
  text: string
  /** 正在流式输出：解析器把未闭合的语法当作进行中，代码块暂不高亮 */
  streaming?: boolean
  className?: string
}

export const Markdown = memo(function Markdown({ text, streaming = false, className }: MarkdownProps) {
  const isDark = useIsDark()
  const indexKey = useId()

  // 链接一律交给系统浏览器；宿主只放行 http(s)
  const onClick = useCallback((e: MouseEvent<HTMLDivElement>) => {
    const anchor = (e.target as HTMLElement).closest('a[href]')
    if (!anchor) return
    e.preventDefault()
    const href = anchor.getAttribute('href')
    if (href) void host.openExternal(href).catch(() => {})
  }, [])

  return (
    <div className={cn('markdown text-[length:var(--chat-text-body)] leading-relaxed', className)} onClick={onClick}>
      <MarkdownRender
        customId={CUSTOM_ID}
        indexKey={indexKey}
        customMarkdownIt={configureMath}
        content={text}
        final={!streaming}
        fade={false}
        smoothStreaming={false}
        // 内置虚拟窗口只能前进，回看长回复会留下空白；保留分批渲染，不移除已加载正文。
        maxLiveNodes={0}
        isDark={isDark}
        themes={CODE_THEMES}
        codeBlockOptions={CODE_BLOCK_OPTIONS}
        codeBlockProps={codeBlockProps}
      />
    </div>
  )
})
