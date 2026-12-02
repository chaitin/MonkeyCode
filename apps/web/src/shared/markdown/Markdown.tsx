/**
 * [INPUT]: Markdown 正文、流式状态和上层注入的图片/文件访问通道。
 * [OUTPUT]: 使用共享解析配置的可选择复制正文，文件引用经验证后打开，网页链接交给宿主。
 * [POS]: 共享正文渲染入口；原始 HTML 保留为文本，限长的会话预览只排版，不打开资源。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
import { memo, useCallback, useId, type MouseEvent } from 'react'
import MarkdownRender, { TableNode, setCustomComponents, withMarkstreamComponentDisplay, type NodeComponentProps, type NodeRendererCodeBlockProps } from 'markstream-react'
import { cn } from '@monkeyai/ui/lib/utils'
import { host } from '@/services/host'
import { useIsDark } from '@/shared/theme/ThemeProvider'
import { CODE_BLOCK_OPTIONS, CompactCodeBlocksContext, StreamingCodeBlock } from './CodeBlock'
import { ChatCodeBlock } from './ChatCodeBlock'
import { MarkdownList } from './List'
import { configureParser } from './parser'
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
const components = {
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
}
const CHAT_ID = 'monkeyai-chat'
setCustomComponents(CUSTOM_ID, components)
setCustomComponents(CHAT_ID, { ...components, code_block: ChatCodeBlock })

// 预览可能截在链接、图片地址或代码围栏中间。只排版已收到的文字，完整消息接手后再启用资源和操作。
const PREVIEW_ID = 'monkeyai-history-preview'
function PreviewCode({ node }: NodeComponentProps<{ code?: string }>) {
  return <pre className="overflow-x-auto"><code>{node.code}</code></pre>
}
setCustomComponents(PREVIEW_ID, {
  list: MarkdownList,
  table: TableNode,
  code_block: PreviewCode,
  mermaid: PreviewCode,
  image: withMarkstreamComponentDisplay(({ node }: NodeComponentProps<{ alt?: string }>) => <span>{node.alt}</span>, 'inline'),
  link: withMarkstreamComponentDisplay(({ node }: NodeComponentProps<{ text?: string }>) => <span>{node.text}</span>, 'inline'),
  html_block: withMarkstreamComponentDisplay(RawHtmlBlock, 'block'),
  html_inline: withMarkstreamComponentDisplay(RawHtmlInline, 'inline'),
})

/** 代码块 shiki 主题，顺序固定为 [dark, light] */
const CODE_THEMES = ['github-dark', 'github-light'] as const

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
  variant?: 'document' | 'chat' | 'thought' | 'chat-preview'
  snippetCodeBlocks?: boolean
  /** 正在流式输出：解析器把未闭合的语法当作进行中，代码块暂不高亮 */
  streaming?: boolean
  className?: string
  /** 工作区路径图片的渲染方式；不给则这类图片只显示文件名 */
  images?: MarkdownImages
  files?: MarkdownFiles
}

export type { MarkdownImages } from './MarkdownImage'
export type { MarkdownFiles } from './MarkdownFile'

export const Markdown = memo(function Markdown({ text, variant = 'document', snippetCodeBlocks = false, streaming = false, className, images, files }: MarkdownProps) {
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
    <div className={cn('markdown select-text', variant !== 'document' && 'markdown-chat', 'text-base', 'leading-relaxed', className)} data-streaming={streaming || undefined} onClick={onClick}>
      <MarkdownImageContext.Provider value={images ?? null}>
      <MarkdownFileContext.Provider value={files ?? null}>
        <CompactCodeBlocksContext.Provider value={variant === 'thought'}>
          <MarkdownRender
            customId={variant === 'chat-preview' ? PREVIEW_ID : variant === 'chat' || snippetCodeBlocks ? CHAT_ID : CUSTOM_ID}
            indexKey={indexKey}
            customMarkdownIt={configureParser}
            content={text}
            final={!streaming}
            fade={false}
            smoothStreaming={false}
            // 只有运行时限长的预览一次排好；正式消息保留分批渲染。
            batchRendering={variant !== 'chat-preview'}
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
