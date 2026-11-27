/**
 * [INPUT]: 依赖用户原文、正文节点、Markdown 偏好、预览交接时的展开状态、共享 Collapsible 与 Button、翻译和贴底解除回调。
 * [OUTPUT]: 提供 UserMessageBubble；长消息预览保留换行和缩进，提供链接式展开入口，展开后恢复完整正文排版；选择搜索结果时展开目标正文。
 * [POS]: UserMessage 的正文外壳；采用 shadcn Bubble 的 Show More 组合，附件和原文复制由调用方保留。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
import { useId, useLayoutEffect, useRef, useState, type ReactNode } from 'react'
import { useTranslation } from 'react-i18next'
import { HugeiconsIcon } from '@hugeicons/react'
import { ArrowDown01Icon } from '@hugeicons/core-free-icons'
import { Button } from '@monkeyai/ui/components/button'
import { Collapsible, CollapsibleTrigger } from '@monkeyai/ui/components/collapsible'
import './user-message-bubble.css'

const PREVIEW_LENGTH = 180
const PREVIEW_LINES = 6

export function UserMessageBubble({ text, markdown, onBeforeToggle, initiallyExpanded = false, onExpandedChange, revealKey, children }: { text: string; markdown: boolean; onBeforeToggle?: () => void; initiallyExpanded?: boolean; onExpandedChange?: (open: boolean) => void; revealKey?: unknown; children: ReactNode }) {
  const { t } = useTranslation()
  const contentId = useId()
  const bubble = useRef<HTMLDivElement>(null)
  const restorePosition = useRef(false)
  const [expanded, setExpanded] = useState(initiallyExpanded)
  useLayoutEffect(() => { if (revealKey) setExpanded(true) }, [revealKey])
  const characters = Array.from(text)
  const isLong = characters.length > PREVIEW_LENGTH || text.split(/\r?\n/).length > PREVIEW_LINES
  // 预览保留原始换行、空行和缩进；按 Unicode 码点截断，不拆开代理对。
  const preview = characters.slice(0, PREVIEW_LENGTH).join('') + '…'

  useLayoutEffect(() => {
    if (restorePosition.current) {
      restorePosition.current = false
      bubble.current?.scrollIntoView({ block: 'nearest', behavior: 'instant' })
    }
  }, [expanded])

  const changeOpen = (open: boolean) => {
    onBeforeToggle?.()
    restorePosition.current = !open
    setExpanded(open)
    onExpandedChange?.(open)
  }

  return <Collapsible ref={bubble} open={expanded} onOpenChange={changeOpen} className="user-message-bubble flex min-w-0 max-w-full flex-col rounded-2xl rounded-br-sm bg-primary px-4 py-2.5 text-base wrap-break-word text-primary-foreground select-text" data-user-markdown={markdown || undefined}>
    <div id={contentId} className="user-message-viewport">
      {isLong && !expanded
        ? <div className="user-message-preview">{preview}</div>
        : <div className={'user-message-content flex min-w-0 flex-col gap-2' + (markdown ? '' : ' whitespace-pre-wrap')}>{children}</div>}
    </div>
    {isLong && <CollapsibleTrigger aria-controls={contentId} render={<Button variant="link" size="sm" className="user-message-toggle">
      {t(expanded ? 'session.collapseMessage' : 'session.expandMessage')}
      <HugeiconsIcon icon={ArrowDown01Icon} size={14} strokeWidth={1.5} aria-hidden="true" />
    </Button>} />}
  </Collapsible>
}
