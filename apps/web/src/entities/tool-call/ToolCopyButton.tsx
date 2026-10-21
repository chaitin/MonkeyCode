/**
 * [INPUT]: 原始复制值和可选的操作名称。
 * [OUTPUT]: 带成功、失败反馈的工具复制按钮。
 * [POS]: 工具详情与目录共用的复制入口，始终复制完整值。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
import { useEffect, useState } from 'react'
import { useTranslation } from 'react-i18next'
import { HugeiconsIcon } from '@hugeicons/react'
import { Copy01Icon, Tick02Icon } from '@hugeicons/core-free-icons'
import { Button } from '@monkeyai/ui/components/button'

export function ToolCopyButton({ text, label }: { text: string; label?: string }) {
  const { t } = useTranslation()
  const [state, setState] = useState<'idle' | 'copied' | 'failed'>('idle')
  useEffect(() => {
    if (state === 'idle') return
    const timer = setTimeout(() => setState('idle'), 2000)
    return () => clearTimeout(timer)
  }, [state])
  const feedback = state === 'idle' ? label ?? t('tools.copy') : t(state === 'copied' ? 'tools.copied' : 'tools.copyFailed')
  return (
    <Button type="button" variant="ghost" size="icon-xs" className="tool-copy shrink-0 text-muted-foreground" title={feedback} aria-label={feedback} onClick={() => {
      void Promise.resolve().then(() => navigator.clipboard.writeText(text)).then(() => setState('copied'), () => setState('failed'))
    }}>
      <HugeiconsIcon icon={state === 'copied' ? Tick02Icon : Copy01Icon} size={12} aria-hidden="true" />
      <span className="sr-only" role="status">{state === 'idle' ? '' : feedback}</span>
    </Button>
  )
}
