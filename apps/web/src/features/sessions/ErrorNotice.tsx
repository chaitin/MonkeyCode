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
  // 传裸字符串：errorCode() 只对字符串做整串匹配，对对象才按 ':' 切段逐段找已知码，
  // 而这里的 reason 可能是原样透传的引擎原文，分段匹配会把凑巧含已知码的原文误映射
  return (
    <div className="message-error" role="note">
      <HugeiconsIcon icon={Alert02Icon} size={12} strokeWidth={1.7} aria-hidden="true" />
      <span className="message-error-text select-text">{friendlyError(part.reason, t)}</span>
    </div>
  )
}
