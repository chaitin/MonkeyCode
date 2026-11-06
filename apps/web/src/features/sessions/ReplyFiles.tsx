import { useLayoutEffect, useRef, useState } from 'react'
import { useTranslation } from 'react-i18next'
import { HugeiconsIcon } from '@hugeicons/react'
import { ArrowRight01Icon, File01Icon } from '@hugeicons/core-free-icons'
import type { SessionFileChange } from '@monkeyai/protocol'
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from '@monkeyai/ui/components/collapsible'
import { Button } from '@monkeyai/ui/components/button'
import { ChangedFileList, isPreviewable, type FileOpenMode } from '@/entities/session-file/ChangedFileList'
import './session-results.css'

/**
 * [INPUT]: 本轮成功改动的文件与打开回调。
 * [OUTPUT]: 文件摘要及预览；预览和完整列表的切换只在同一层过渡高度。
 * [POS]: 回复尾部文件入口，结束时间保留在正常文档流中。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
export function ReplyFiles({ files, cwd, onOpenFile }: { files: SessionFileChange[]; cwd: string; onOpenFile: (file: SessionFileChange, mode: FileOpenMode) => void }) {
  const { t } = useTranslation()
  const [open, setOpen] = useState(false)
  const bodyRef = useRef<HTMLDivElement>(null)
  const fromHeight = useRef<number | null>(null)
  useLayoutEffect(() => {
    const body = bodyRef.current
    const from = fromHeight.current
    fromHeight.current = null
    if (!body || from === null || window.matchMedia('(prefers-reduced-motion: reduce)').matches) return
    // 把预览和完整列表当作同一块内容，不能先删预览矮一截，再从零展开。
    const to = body.scrollHeight
    body.style.overflow = 'hidden'
    const animation = body.animate([{ height: from + 'px' }, { height: to + 'px' }], {
      duration: 240,
      easing: 'cubic-bezier(0.33, 0, 0.2, 1)',
    })
    void animation.finished.then(() => { body.style.overflow = '' }, () => {})
    return () => {
      animation.cancel()
      body.style.overflow = ''
    }
  }, [open])
  if (!files.length) return null
  const previews = files.filter(isPreviewable).slice(0, 2)
  return (
    <Collapsible open={open} onOpenChange={next => {
      fromHeight.current = bodyRef.current?.getBoundingClientRect().height ?? 0
      setOpen(next)
    }} className="reply-files">
      <CollapsibleTrigger className="reply-files-trigger">
        <HugeiconsIcon icon={ArrowRight01Icon} size={12} className="execution-chevron" data-open={open || undefined} aria-hidden="true" />
        {t('files.changed', { count: files.length })}
      </CollapsibleTrigger>
      <div ref={bodyRef} className="reply-files-body">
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
      </div>
    </Collapsible>
  )
}
