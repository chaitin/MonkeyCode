import { memo, useCallback, useId, type MouseEvent } from 'react'
import MarkdownRender, { setCustomComponents, type CodeBlockOptions, type NodeRendererCodeBlockProps, type NodeRendererProps } from 'markstream-react'
import { cn } from '@monkeyai/ui/lib/utils'
import { host } from '@/services/host'
import { useIsDark } from '@/shared/theme/ThemeProvider'
import { StreamingCodeBlock } from './CodeBlock'
import { MarkdownList } from './List'

// 模型输出与资源详情的 Markdown 渲染；用户消息和工具输出保持纯文本。
// markstream-react 流式期间只重解析追加的尾部；代码块由 StreamingCodeBlock 接管：
// 未闭合时纯文本，闭合后高亮一次，不会像 @streamdown/code 那样每个 chunk 重新分词并缓存。

/** 本应用的组件注册命名空间，MarkdownRender 通过 customId 取用 */
const CUSTOM_ID = 'monkeyai'
setCustomComponents(CUSTOM_ID, { code_block: StreamingCodeBlock, list: MarkdownList })

/** 代码块 shiki 主题，顺序固定为 [dark, light] */
const CODE_THEMES = ['github-dark', 'github-light'] as const

// 代码不换行，横向滚动，和流式阶段的纯文本占位块保持一致
const codeBlockOptions: CodeBlockOptions = { fontSize: 12, lineHeight: 18, maxHeight: 480, overflow: 'scroll' }

type MarkdownIt = Parameters<NonNullable<NodeRendererProps['customMarkdownIt']>>[0]
interface InlineState {
  src: string
  pos: number
  push(type: string, tag: string, nesting: number): { content: string; markup: string; raw?: string; loading?: boolean }
}
type InlineRule = (state: InlineState, silent: boolean) => boolean

// 替换解析器内置的行内公式规则：只认 \(...\) 和行内 $$...$$，单个 $ 一律当普通文本。
// 模型输出里 $HOME、$1、$5 太常见，内置规则会把 "$5 到 $10" 整段当成公式；
// 而只拦截 $ 再转发给内置规则会触发它内部的状态 bug（返回 true 却不前进）。块级 $$ 和 \[...\] 由块规则处理，不受影响。
const inlineMathWithoutSingleDollar: InlineRule = (state, silent) => {
  const { src, pos } = state
  const ch = src.charCodeAt(pos)
  let open: string
  let close: string
  if (ch === 0x5c && src.charCodeAt(pos + 1) === 0x28 && src.charCodeAt(pos - 1) !== 0x5c) {
    open = '\\('
    close = '\\)'
  } else if (ch === 0x24 && src.charCodeAt(pos + 1) === 0x24) {
    open = '$$'
    close = '$$'
  } else {
    return false
  }
  const endPos = src.indexOf(close, pos + open.length)
  if (endPos < 0) return false
  const content = src.slice(pos + open.length, endPos)
  if (!content.trim()) return false
  if (!silent) {
    const token = state.push('math_inline', 'math', 0)
    token.content = content
    token.markup = open === '$$' ? '$$' : '\\(\\)'
    token.raw = open + content + close
    token.loading = false
  }
  state.pos = endPos + close.length
  return true
}

function disableSingleDollarMath(md: MarkdownIt): MarkdownIt {
  const ruler = md.inline.ruler as unknown as { at(name: string, fn: InlineRule): void }
  ruler.at('math', inlineMathWithoutSingleDollar)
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
    <div className={cn('markdown text-sm leading-relaxed', className)} onClick={onClick}>
      <MarkdownRender
        customId={CUSTOM_ID}
        indexKey={indexKey}
        customMarkdownIt={disableSingleDollarMath}
        content={text}
        final={!streaming}
        fade={false}
        smoothStreaming={false}
        // 内置虚拟窗口只能前进，回看长回复会留下空白；保留分批渲染，不移除已加载正文。
        maxLiveNodes={0}
        isDark={isDark}
        themes={CODE_THEMES}
        codeBlockOptions={codeBlockOptions}
        codeBlockProps={codeBlockProps}
      />
    </div>
  )
})
