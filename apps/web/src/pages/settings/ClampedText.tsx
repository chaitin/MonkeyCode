/**
 * [INPUT]: 依赖 React 布局测量与共享 Tooltip。
 * [OUTPUT]: 导出 ClampedText，仅在文字截断时显示全文气泡。
 * [POS]: 设置资源的说明文字；根据实际高度判断是否截断。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
import { useLayoutEffect, useRef, useState } from 'react'
import { Tooltip, TooltipContent, TooltipTrigger } from '@monkeyai/ui/components/tooltip'

const CLAMP = { 1: 'line-clamp-1', 2: 'line-clamp-2', 3: 'line-clamp-3' } as const

/**
 * 多行截断的说明文字。只有真被截掉的才在悬停或聚焦时用应用自己的气泡显示全文，
 * 短文本不弹；不用浏览器的 title，它要等一秒多才出现而且样式跟着系统走。
 */
export function ClampedText({ text, lines = 2, className = '' }: { text: string; lines?: keyof typeof CLAMP; className?: string }) {
  const ref = useRef<HTMLParagraphElement>(null)
  const [clamped, setClamped] = useState(false)
  useLayoutEffect(() => {
    const element = ref.current
    if (!element) return
    const measure = () => setClamped(element.scrollHeight > element.clientHeight + 1)
    measure()
    if (typeof ResizeObserver === 'undefined') return
    const observer = new ResizeObserver(measure)
    observer.observe(element)
    return () => observer.disconnect()
  }, [text, lines])
  return (
    <Tooltip disabled={!clamped}>
      {/* 全局的气泡是即时弹出的（按钮说明）；正文上的要等一下，扫过去时不能一路弹 */}
      <TooltipTrigger delay={500} render={<div tabIndex={clamped ? 0 : undefined} className="min-w-0 cursor-default rounded-sm outline-none focus-visible:ring-2 focus-visible:ring-ring/50" />}>
        <p ref={ref} className={`${CLAMP[lines]} break-words ${className}`}>{text}</p>
      </TooltipTrigger>
      <TooltipContent align="start" className="block max-w-[min(28rem,calc(100vw-2rem))] leading-relaxed break-words whitespace-pre-wrap">{text}</TooltipContent>
    </Tooltip>
  )
}
