/**
 * [INPUT]: 读取文件选段坐标、内联原文或快照打开回调，以及桌面语言词条。
 * [OUTPUT]: 导出 FileSelectionCard，在消息中展示文件名、行号和选段快照。
 * [POS]: 会话附件卡片。行号按界面语言显示，路径和原文保留原值。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
import { selectionLabel, type SourceSelection } from '@monkeyai/protocol'
import { Popover, PopoverContent, PopoverTrigger } from '@monkeyai/ui/components/popover'
import { useTranslation } from 'react-i18next'
import { FileTypeIcon } from '@/shared/FileTypeIcon'
import './message-quote.css'

export function FileSelectionCard({ selection: s, onOpenSnapshot }: { selection: SourceSelection; onOpenSnapshot?: () => void }) {
  const { t } = useTranslation()
  const end = s.endColumn === 1 && s.endLine > s.startLine ? s.endLine - 1 : s.endLine
  const lines = end === s.startLine
    ? t('fileSelection.line', { start: s.startLine })
    : t('fileSelection.lines', { start: s.startLine, end })
  const title = selectionLabel(s)
  const content = <><span className="attachment-card-preview"><FileTypeIcon path={s.path} size={16} variant="attachment" /></span><span className="attachment-card-title"><bdi>{s.path.split('/').at(-1)}</bdi> · {lines}</span></>
  const props = { className: 'attachment-card', 'data-attachment-kind': 'file-selection', 'data-search-ignore': '', title }
  if (s.text !== undefined) return <Popover>
    <PopoverTrigger {...props}>{content}</PopoverTrigger>
    <PopoverContent side="top" align="end" className="message-quote-hover" aria-label={title}>
      <div className="message-quote-heading break-all">{title}</div>
      <pre className="message-quote-full-text" tabIndex={0}>{s.text}</pre>
    </PopoverContent>
  </Popover>
  return onOpenSnapshot ? <button type="button" {...props} onClick={onOpenSnapshot}>{content}</button> : <div {...props} role="note">{content}</div>
}
