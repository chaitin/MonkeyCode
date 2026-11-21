/**
 * [INPUT]: 依赖错误原因码、可选原始报错、共用错误解包与工具复制按钮。
 * [OUTPUT]: 有原文的记录共用会话错误摘要，详情默认收起，展开可选择和复制完整原文。
 * [POS]: 会话消息流的错误展示边界；实时与历史共用，不重复播报历史错误。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
import { useId, useState } from 'react'
import { useTranslation } from 'react-i18next'
import { HugeiconsIcon } from '@hugeicons/react'
import { Alert02Icon, ArrowRight01Icon } from '@hugeicons/core-free-icons'
import type { ErrorPart } from '@monkeyai/protocol'
import { friendlyError, sessionErrorSummary, upstreamErrorMessage } from '@/shared/errors'
import { ToolCopyButton } from '@/entities/tool-call/ToolCopyButton'
import './error-notice.css'

/**
 * 消息流里的一条错误记录：居中分隔线配警示色，与普通压缩信息行区分。
 * 不用 packages/ui 的 Alert——那是带边框的卡片且写死 role="alert"，回翻历史时读屏会反复播报；
 * 那个形态留给底部横幅，两者形态不同才好区分「这一轮出过错」和「现在有个错要你处理」。
 */
export function ErrorNotice({ part }: { part: ErrorPart }) {
  const { t } = useTranslation()
  const [open, setOpen] = useState(false)
  const detailsId = useId()
  const raw = part.rawError?.trim() ? part.rawError : undefined
  const message = open && raw ? upstreamErrorMessage(raw) : undefined
  // 传裸字符串：errorCode() 只对字符串做整串匹配，对对象才按 ':' 切段逐段找已知码，
  // 而这里的 reason 可能是原样透传的引擎原文，分段匹配会把凑巧含已知码的原文误映射
  return (
    <div className="message-error-record" role="note">
      <div className="message-error">
        <HugeiconsIcon icon={Alert02Icon} size={12} strokeWidth={1.7} aria-hidden="true" />
        <span className="message-error-text select-text">{raw ? sessionErrorSummary(part.reason, t) : friendlyError(part.reason, t)}</span>
        {raw && <button type="button" className="message-error-toggle" aria-expanded={open} aria-controls={detailsId} aria-label={t(open ? 'errors.hideDetails' : 'errors.showDetails')} onClick={() => setOpen(value => !value)}>
          {t('errors.details')}
          <HugeiconsIcon icon={ArrowRight01Icon} size={12} strokeWidth={1.7} aria-hidden="true" />
        </button>}
      </div>
      {raw && open && <div className="message-error-details" id={detailsId}>
        <div className="message-error-details-heading">
          <span>{t('errors.originalError')}</span>
          <ToolCopyButton text={raw} label={t('errors.copyOriginal')} />
        </div>
        {message && message !== raw && <p className="message-error-provider select-text">{message}</p>}
        <pre className="message-error-raw select-text" tabIndex={0} aria-label={t('errors.originalError')}>{raw}</pre>
      </div>}
    </div>
  )
}
