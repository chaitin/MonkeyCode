/**
 * [INPUT]: 依赖会话文件改动、工作区改动状态词条、路径展示、视频预览判断、共享文件类型图标与按钮。
 * [OUTPUT]: 导出 ChangedFileList、FileOpenMode、isPreviewable 和 preferredMode；向调用方返回文件及建议查看方式。
 * [POS]: 会话正文与工作区共用的改动文件列表；面板选择和文件读取由调用方负责。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
import { useTranslation } from 'react-i18next'
import { HugeiconsIcon } from '@hugeicons/react'
import { ArrowRight01Icon } from '@hugeicons/core-free-icons'
import type { SessionFileChange } from '@monkeyai/protocol'
import { Button } from '@monkeyai/ui/components/button'
import { displayPath } from '@/entities/tool-call/presentation'
import { FileTypeIcon } from '@/shared/FileTypeIcon'
import { isVideoPreviewPath } from '@/shared/file-preview'
import './changed-files.css'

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
              <span className="changed-file-icon"><FileTypeIcon path={file.path} /></span>
              <span className="changed-file-name">
                <span><bdi>{path.slice(split + 1)}</bdi></span>
                {split >= 0 && <small><bdi dir="ltr">{path.slice(0, split)}</bdi></small>}
              </span>
              <span className="changed-file-operation" data-operation={file.operation}>
                {t('workspace.changes.operation.' + file.operation)}
              </span>
              <HugeiconsIcon icon={ArrowRight01Icon} size={12} className="changed-file-arrow" aria-hidden="true" />
            </Button>
          </li>
        )
      })}
    </ul>
  )
}
