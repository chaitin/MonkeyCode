import { useState } from 'react'
import { useTranslation } from 'react-i18next'
import { HugeiconsIcon } from '@hugeicons/react'
import { ArrowRight01Icon, File01Icon } from '@hugeicons/core-free-icons'
import type { SessionFileChange } from '@monkeyai/protocol'
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from '@monkeyai/ui/components/collapsible'
import { Button } from '@monkeyai/ui/components/button'
import { useContextPanel } from '@/shared/layout/useContextPanel'
import { displayPath } from './tool-presentation'
import './session-results.css'

export const isPreviewable = (file: SessionFileChange) => file.operation !== 'deleted' && /\.(html?|md|markdown|png|jpe?g|gif|webp|svg)$/i.test(file.path)

export function ChangedFileList({ files, cwd, selected, onSelect }: { files: SessionFileChange[]; cwd: string; selected?: string; onSelect?: (file: SessionFileChange) => void }) {
  const { t } = useTranslation()
  const panel = useContextPanel()
  return (
    <ul className="changed-file-list">
      {files.map((file) => {
        const path = displayPath(file.path, cwd).replaceAll('\\', '/')
        const split = path.lastIndexOf('/')
        return (
          <li key={file.path}>
            <Button
              type="button"
              variant="ghost"
              className="changed-file-row h-auto justify-start"
              data-selected={selected === file.path || undefined}
              title={file.path}
              onClick={() => onSelect ? onSelect(file) : panel.openFile(file, isPreviewable(file) ? 'preview' : file.operation === 'deleted' ? 'changes' : 'content')}
            >
              <HugeiconsIcon icon={File01Icon} size={15} className="changed-file-icon" aria-hidden="true" />
              <span className="changed-file-name">
                <span>{path.slice(split + 1)}</span>
                {split >= 0 && <small>{path.slice(0, split)}</small>}
              </span>
              <span className="changed-file-operation" data-operation={file.operation}>
                {t('files.operation.' + file.operation)}
              </span>
              <HugeiconsIcon icon={ArrowRight01Icon} size={12} className="changed-file-arrow" aria-hidden="true" />
            </Button>
          </li>
        )
      })}
    </ul>
  )
}

export function ReplyFiles({ files, cwd }: { files: SessionFileChange[]; cwd: string }) {
  const { t } = useTranslation()
  const panel = useContextPanel()
  const [open, setOpen] = useState(false)
  if (!files.length) return null
  const previews = files.filter(isPreviewable).slice(0, 2)
  return (
    <Collapsible open={open} onOpenChange={setOpen} className="reply-files">
      <CollapsibleTrigger className="reply-files-trigger">
        <HugeiconsIcon icon={ArrowRight01Icon} size={12} className="execution-chevron" data-open={open || undefined} aria-hidden="true" />
        {t('files.changed', { count: files.length })}
      </CollapsibleTrigger>
      {!open && previews.length > 0 && (
        <div className="reply-file-previews">
          {previews.map((file) => (
            <Button
              type="button"
              variant="secondary"
              size="sm"
              key={file.path}
              title={file.path}
              className="reply-file-preview h-auto"
              onClick={() => panel.openFile(file, 'preview')}
            >
              <HugeiconsIcon icon={File01Icon} size={14} aria-hidden="true" />
              <span>{file.path.split(/[\\/]/).at(-1)}</span>
              <small>{t('files.preview')}</small>
              <HugeiconsIcon icon={ArrowRight01Icon} size={11} aria-hidden="true" />
            </Button>
          ))}
        </div>
      )}
      <CollapsibleContent>{open && <ChangedFileList files={files} cwd={cwd} />}</CollapsibleContent>
    </Collapsible>
  )
}
