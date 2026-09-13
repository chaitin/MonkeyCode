import type { ReactNode } from 'react'
import { useTranslation } from 'react-i18next'
import type { MessagePart } from '@monkeyai/protocol'
import { Button } from '@monkeyai/ui/components/button'
import { ErrorBoundary } from '@/shared/ErrorBoundary'
import { errorMessage } from '@/shared/errors'

// 单条助手消息的渲染隔离。Markdown、Mermaid、KaTeX 处理的是模型输出这种不受信内容，
// 任一处抛错只让这一条退化成原文，其它消息和输入区照常；流式结束或用户点重试后再渲染一次。

/** 退化显示用的原文：只取正文，思考和工具调用在原文视图里没有意义 */
export function plainText(parts: MessagePart[]): string {
  return parts.flatMap((part) => (part.type === 'text' ? [part.text] : [])).join('\n\n')
}

export function AssistantMessageBoundary({ messageId, parts, streaming, children }: { messageId: string; parts: MessagePart[]; streaming: boolean; children: ReactNode }) {
  const { t } = useTranslation()
  return (
    <ErrorBoundary
      resetKeys={[messageId, streaming]}
      fallback={(error, reset) => (
        <div role="alert" className="flex min-w-0 flex-col gap-2">
          <p className="text-xs text-destructive">
            {t('session.renderFailed', { message: errorMessage(error) })}
            <Button variant="link" size="sm" className="ml-2 h-auto p-0 text-xs" onClick={reset}>
              {t('session.renderRetry')}
            </Button>
          </p>
          <pre className="whitespace-pre-wrap wrap-break-word font-sans text-[length:var(--chat-text-body)] leading-relaxed">{plainText(parts) || t('session.renderEmpty')}</pre>
        </div>
      )}
    >
      {children}
    </ErrorBoundary>
  )
}
