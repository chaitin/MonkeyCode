import { memo, type MouseEvent } from 'react'
import { Streamdown, type Components, type ControlsConfig, type PluginConfig } from 'streamdown'
import { code } from '@streamdown/code'
import { cjk } from '@streamdown/cjk'
import { cn } from '@monkeyai/ui/lib/utils'
import { host } from '@/services/host'

// 模型输出的 Markdown 渲染。只用于 assistant 消息；用户消息和工具输出保持纯文本。
// 流式时 Streamdown 会补全未闭合的语法并按块记忆化，只重解析最后一块。

const plugins: PluginConfig = { code, cjk }

// 下载按钮在 Electron 里没有接保存对话框，先只留复制
const controls: ControlsConfig = {
  code: { copy: true, download: false },
  table: { copy: true, download: false, fullscreen: false },
}

// 链接一律交给系统浏览器；宿主只放行 http(s)
function Anchor({ href, children, node: _node, ...rest }: React.ComponentProps<'a'> & { node?: unknown }) {
  const onClick = (e: MouseEvent<HTMLAnchorElement>) => {
    e.preventDefault()
    if (href) void host.openExternal(href).catch(() => {})
  }
  return (
    <a {...rest} href={href} onClick={onClick} title={href}>
      {children}
    </a>
  )
}

const components: Components = { a: Anchor }

interface MarkdownProps {
  text: string
  /** 正在流式输出：显示光标，并把最后一块当作未完成处理 */
  streaming?: boolean
  className?: string
}

export const Markdown = memo(function Markdown({ text, streaming = false, className }: MarkdownProps) {
  return (
    <Streamdown
      mode="streaming"
      isAnimating={streaming}
      plugins={plugins}
      controls={controls}
      components={components}
      shikiTheme={['github-light', 'github-dark']}
      className={cn('text-sm leading-relaxed [&_pre]:text-xs', className)}
    >
      {text}
    </Streamdown>
  )
})
