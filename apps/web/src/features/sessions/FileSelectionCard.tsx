import { selectionLabel, type SourceSelection } from '@monkeyai/protocol'
import { Popover, PopoverContent, PopoverTrigger } from '@monkeyai/ui/components/popover'
import { useTranslation } from 'react-i18next'
import { FileTypeIcon } from '@/shared/FileTypeIcon'
import { fileType } from '@/shared/file-type'
import { CodeSnippet } from '@/shared/ui/CodeSnippet'
import './message-quote.css'

export function FileSelectionCard({ selection: s, onOpenSnapshot }: { selection: SourceSelection; onOpenSnapshot?: () => void }) {
  const { t } = useTranslation()
  const end = s.endColumn === 1 && s.endLine > s.startLine ? s.endLine - 1 : s.endLine
  const lines = end === s.startLine ? String(end) : s.startLine + '–' + end
  const title = selectionLabel(s)
  const content = <><span className="attachment-card-preview"><FileTypeIcon path={s.path} size={16} variant="attachment" /></span><span className="attachment-card-title">{s.path.split('/').at(-1)} · {t('fileSelection.lines', { lines })}</span></>
  const props = { className: 'attachment-card', 'data-attachment-kind': 'file-selection', 'data-search-ignore': '', title }
  if (s.text !== undefined) return <Popover>
    <PopoverTrigger {...props}>{content}</PopoverTrigger>
    <PopoverContent side="top" align="end" className="message-quote-hover" aria-label={title}>
      <CodeSnippet title={title} language={fileType(s.path).language} startLine={s.startLine} value={s.text}
        code={s.text.replace(/\r\n/g, '\n').replace(/\n$/, '')} maxHeight={240} expandable={false} compact />
    </PopoverContent>
  </Popover>
  return onOpenSnapshot ? <button type="button" {...props} onClick={onOpenSnapshot}>{content}</button> : <div {...props} role="note">{content}</div>
}
