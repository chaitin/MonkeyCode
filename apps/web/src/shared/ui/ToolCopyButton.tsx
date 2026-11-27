/**
 * [INPUT]: 原始复制值、可选的操作名称、按钮样式、悬浮提示方向与结果回调。
 * [OUTPUT]: 带成功、失败反馈的工具复制按钮；可使用共享 Tooltip，调用方可按实际复制结果补充通知。
 * [POS]: 工具详情、目录与文件路径工具栏共用的复制入口，始终复制完整值。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
import { useEffect, useState, type ComponentProps } from 'react'
import { useTranslation } from 'react-i18next'
import { HugeiconsIcon } from '@hugeicons/react'
import { Copy01Icon, Tick02Icon } from '@hugeicons/core-free-icons'
import { Button } from '@monkeyai/ui/components/button'
import { Tooltip, TooltipContent, TooltipTrigger } from '@monkeyai/ui/components/tooltip'

export function ToolCopyButton({ text, label, className = '', tooltipSide, onCopyResult }: { text: string; label?: string; className?: string; tooltipSide?: ComponentProps<typeof TooltipContent>['side']; onCopyResult?(copied: boolean): void }) {
  const { t } = useTranslation()
  const [state, setState] = useState<'idle' | 'copied' | 'failed'>('idle')
  useEffect(() => {
    if (state === 'idle') return
    const timer = setTimeout(() => setState('idle'), 2000)
    return () => clearTimeout(timer)
  }, [state])
  const feedback = state === 'idle' ? label ?? t('tools.copy') : t(state === 'copied' ? 'tools.copied' : 'tools.copyFailed')
  const button = (
    <Button type="button" variant="ghost" size="icon-xs" className={'tool-copy shrink-0 text-muted-foreground ' + className} title={tooltipSide ? undefined : feedback} aria-label={feedback} onClick={() => {
      void Promise.resolve().then(() => navigator.clipboard.writeText(text)).then(() => { setState('copied'); onCopyResult?.(true) }, () => { setState('failed'); onCopyResult?.(false) })
    }}>
      <HugeiconsIcon icon={state === 'copied' ? Tick02Icon : Copy01Icon} size={12} aria-hidden="true" />
      <span className="sr-only" role="status">{state === 'idle' ? '' : feedback}</span>
    </Button>
  )
  return tooltipSide ? <Tooltip><TooltipTrigger render={button} /><TooltipContent side={tooltipSide}>{feedback}</TooltipContent></Tooltip> : button
}
