import { useTranslation } from 'react-i18next'
import { HugeiconsIcon } from '@hugeicons/react'
import { Alert02Icon } from '@hugeicons/core-free-icons'
import type { ErrorPart } from '@monkeyai/protocol'
import { friendlyError } from '@/shared/errors'

/**
 * 消息流里的一条错误记录：和压缩记录同款的居中分隔线，只是用警示色。
 * 不用 packages/ui 的 Alert——那是带边框的卡片且写死 role="alert"，回翻历史时读屏会反复播报；
 * 那个形态留给底部横幅，两者形态不同才好区分「这一轮出过错」和「现在有个错要你处理」。
 */
export function ErrorNotice({ part }: { part: ErrorPart }) {
  const { t } = useTranslation()
  // 包一层对象：friendlyError 对裸字符串会走错误码的分段匹配，容易把引擎原文误映射
  return (
    <div className="message-error" role="note">
      <HugeiconsIcon icon={Alert02Icon} size={12} strokeWidth={1.7} aria-hidden="true" />
      <span className="message-error-text">{friendlyError({ message: part.reason }, t)}</span>
    </div>
  )
}
