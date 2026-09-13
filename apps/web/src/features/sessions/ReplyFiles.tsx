import { useState } from 'react'
import { useTranslation } from 'react-i18next'
import { HugeiconsIcon } from '@hugeicons/react'
import { ArrowRight01Icon, File01Icon } from '@hugeicons/core-free-icons'
import type { SessionFileChange } from '@monkeyai/protocol'
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from '@monkeyai/ui/components/collapsible'
import { Button } from '@monkeyai/ui/components/button'
import { ChangedFileList, isPreviewable, type FileOpenMode } from '@/entities/session-file/ChangedFileList'
import './session-results.css'

/** 本轮成功改动的摘要。打开文件的动作由页面接到工作区面板，这里不知道右栏的存在。 */
export function ReplyFiles({ files, cwd, onOpenFile }: { files: SessionFileChange[]; cwd: string; onOpenFile: (file: SessionFileChange, mode: FileOpenMode) => void }) {
  const { t } = useTranslation()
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
              onClick={() => onOpenFile(file, 'preview')}
            >
              <HugeiconsIcon icon={File01Icon} size={14} aria-hidden="true" />
              <span>{file.path.split(/[\\/]/).at(-1)}</span>
              <small>{t('files.preview')}</small>
              <HugeiconsIcon icon={ArrowRight01Icon} size={11} aria-hidden="true" />
            </Button>
          ))}
        </div>
      )}
      <CollapsibleContent>{open && <ChangedFileList files={files} cwd={cwd} onSelect={onOpenFile} />}</CollapsibleContent>
    </Collapsible>
  )
}
