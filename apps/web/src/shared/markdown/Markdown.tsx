/**
 * [INPUT]: Markdown 正文、流式状态和上层注入的图片/文件访问通道。
 * [OUTPUT]: 可选择复制的受控 Markdown，文件引用经验证后打开，网页链接交给宿主。
 * [POS]: 共享正文渲染入口；原始 HTML 保留为文本。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
import { memo, useCallback, useId, type MouseEvent } from 'react'
import MarkdownRender, { setCustomComponents, withMarkstreamComponentDisplay, type NodeComponentProps, type NodeRendererCodeBlockProps, type NodeRendererProps } from 'markstream-react'
import { cn } from '@monkeyai/ui/lib/utils'
import { host } from '@/services/host'
import { useIsDark } from '@/shared/theme/ThemeProvider'
import { CODE_BLOCK_OPTIONS, CompactCodeBlocksContext, StreamingCodeBlock } from './CodeBlock'
import { MarkdownList } from './List'
import { MarkdownTable } from './MarkdownTable'
import { MermaidBlock } from './MermaidBlock'
import { MarkdownImage, MarkdownImageContext, type MarkdownImages } from './MarkdownImage'
import { MarkdownFileContext, MarkdownInlineCode, MarkdownLink, type MarkdownFiles } from './MarkdownFile'

// 模型输出与资源详情的 Markdown 渲染。用户气泡有自己的受限排版，不走这里；工具输出保持纯文本。
// markstream-react 流式期间只重解析追加的尾部；代码块由 StreamingCodeBlock 接管：
// 未闭合时纯文本，闭合后高亮一次，不会像 @streamdown/code 那样每个 chunk 重新分词并缓存。

/** 本应用的组件注册命名空间，MarkdownRender 通过 customId 取用 */
const CUSTOM_ID = 'monkeyai'

// 模型和工具输出是不受信内容：原始 HTML 一律按原文显示，不进 DOM。
// markstream 自己会从文本里识别 HTML 标签生成 html_block / html_inline 节点（不经 markdown-it 的 html 开关），
// 默认渲染走 dangerouslySetInnerHTML 加它自带的 sanitizer；这里用自定义组件接管这两种节点，只输出 node.raw 的文字。
type RawHtmlNode = { raw?: string; content?: string }
function RawHtmlBlock({ node }: NodeComponentProps<RawHtmlNode>) {
  return <p className="whitespace-pre-wrap break-words">{node.raw ?? node.content ?? ''}</p>
}
function RawHtmlInline({ node }: NodeComponentProps<RawHtmlNode>) {
  return <span className="whitespace-pre-wrap break-words">{node.raw ?? node.content ?? ''}</span>
}
setCustomComponents(CUSTOM_ID, {
  code_block: StreamingCodeBlock,
  list: MarkdownList,
  // 表格右上角加复制入口，内置表格照常渲染
  table: MarkdownTable,
  mermaid: MermaidBlock,
  // 图片按来源分流：data 直接显示，远程只给外开入口，工作区路径交给上层经会话读取
  image: withMarkstreamComponentDisplay(MarkdownImage, 'inline'),
  link: withMarkstreamComponentDisplay(MarkdownLink, 'inline'),
  inline_code: withMarkstreamComponentDisplay(MarkdownInlineCode, 'inline'),
  html_block: withMarkstreamComponentDisplay(RawHtmlBlock, 'block'),
  html_inline: withMarkstreamComponentDisplay(RawHtmlInline, 'inline'),
})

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

/** 中日文字、假名、全角标点：公式里出现这些字符只可能是被 $ 夹住的正文 */
const CJK = /[　-ヿ㐀-䶿一-鿿＀-￯]/
/** TeX 记号：命令、上下标、花括号、等号。带中文的公式（\text{速度}）靠它保住 */
const TEX_MARK = /[\\^_{}=]/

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
  // 夹着中文又没有任何 TeX 记号的内容不是公式。"~$7T ｜ 银行 ~$6T" 这种相邻金额，正文流到 "~$"
  // 时结束符后的字符还没到，上面按金额排除的判断暂时落空，中文就会被送进 KaTeX：它既排不出来
  // （刷一串 unicodeTextInMathMode 警告，内容里的 % 还会把后半段当注释吃掉），也没有渲染的意义。
  if (CJK.test(content) && !TEX_MARK.test(content)) return false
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

function configureParser(md: MarkdownIt): MarkdownIt {
  // file: is rendered by our controlled file component, never emitted as a browser URL.
  const parser = md as unknown as { validateLink(url: string): boolean }
  const validateLink = parser.validateLink.bind(parser)
  parser.validateLink = url => /^file:/i.test(url) || validateLink(url)
  // 关掉 markdown-it 自己的 html 规则：块级 HTML 不再作为 html_block token 进入解析结果；
  // 行内标签由 markstream 另行识别，靠上面注册的自定义组件按原文显示。
  ;(md as unknown as { set(options: { html: boolean }): unknown }).set({ html: false })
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
  /** 文档保留阅读间距；会话正文和思考过程显式使用紧凑排版。 */
  variant?: 'document' | 'chat'
  /** 正在流式输出：解析器把未闭合的语法当作进行中，代码块暂不高亮 */
  streaming?: boolean
  className?: string
  /** 工作区路径图片的渲染方式；不给则这类图片只显示文件名 */
  images?: MarkdownImages
  files?: MarkdownFiles
}

export type { MarkdownImages } from './MarkdownImage'
export type { MarkdownFiles } from './MarkdownFile'

export const Markdown = memo(function Markdown({ text, variant = 'document', streaming = false, className, images, files }: MarkdownProps) {
  const isDark = useIsDark()
  const indexKey = useId()

  // 文件引用由 MarkdownFile 的按钮接管，其余链接交给宿主，宿主只放行 http(s)。
  const onClick = useCallback((e: MouseEvent<HTMLDivElement>) => {
    if (e.defaultPrevented) return
    const anchor = (e.target as HTMLElement).closest('a[href]')
    if (!anchor) return
    e.preventDefault()
    const href = anchor.getAttribute('href')
    if (href) void host.openExternal(href).catch(() => {})
  }, [])

  return (
    <div className={cn('markdown select-text', variant === 'chat' && 'markdown-chat', 'text-base', 'leading-relaxed', className)} data-streaming={streaming || undefined} onClick={onClick}>
      <MarkdownImageContext.Provider value={images ?? null}>
      <MarkdownFileContext.Provider value={files ?? null}>
        <CompactCodeBlocksContext.Provider value={variant === 'chat'}>
          <MarkdownRender
            customId={CUSTOM_ID}
            indexKey={indexKey}
            customMarkdownIt={configureParser}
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
        </CompactCodeBlocksContext.Provider>
      </MarkdownFileContext.Provider>
      </MarkdownImageContext.Provider>
    </div>
  )
})
