import { useTranslation } from 'react-i18next'
import { HugeiconsIcon } from '@hugeicons/react'
import { ArrowRight01Icon, File01Icon } from '@hugeicons/core-free-icons'
import type { SessionFileChange } from '@monkeyai/protocol'
import { Button } from '@monkeyai/ui/components/button'
import { displayPath } from '@/entities/tool-call/presentation'
import { isVideoPreviewPath } from '@/shared/file-preview'
import './changed-files.css'

// 会话改动文件的列表：会话正文的成果摘要和工作区的变更页共用。点击时把文件和建议的查看方式交给调用方，
// 这里不知道右栏的存在。

export type FileOpenMode = 'content' | 'preview' | 'changes'

export const isPreviewable = (file: SessionFileChange) => file.operation !== 'deleted' && (isVideoPreviewPath(file.path) || /\.(html?|md|markdown|png|jpe?g|gif|webp|svg)$/i.test(file.path))

/** 打开文件时的默认方式：能预览的看成果，删掉的看改动，其它看内容 */
export const preferredMode = (file: SessionFileChange): FileOpenMode => (isPreviewable(file) ? 'preview' : file.operation === 'deleted' ? 'changes' : 'content')

export function ChangedFileList({ files, cwd, selected, onSelect }: { files: SessionFileChange[]; cwd: string; selected?: string; onSelect: (file: SessionFileChange, mode: FileOpenMode) => void }) {
  const { t } = useTranslation()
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
              onClick={() => onSelect(file, preferredMode(file))}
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
