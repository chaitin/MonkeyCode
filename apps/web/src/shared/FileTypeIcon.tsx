/**
 * [INPUT]: 文件路径与共享 file-type 分类，沿用 Hugeicons 图标。
 * [OUTPUT]: 按文件类型展示有区分度的图标；普通文件保持中性色。
 * [POS]: 文件树与会话改动列表共用的展示组件，不恢复文件名旁已移除的图标。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
import { HugeiconsIcon } from '@hugeicons/react'
import { File01Icon, FileCodeIcon, FileCogIcon, FileTextIcon, FileImageIcon, FileAudioIcon, FileVideoIcon, Pdf01Icon, FileSpreadsheetIcon, FileChartPieIcon, FileZipIcon, FileTerminalIcon } from '@hugeicons/core-free-icons'
import { fileType, type FileKind } from './file-type'

const icons = { file: File01Icon, code: FileCodeIcon, config: FileCogIcon, text: FileTextIcon, image: FileImageIcon, audio: FileAudioIcon, video: FileVideoIcon, pdf: Pdf01Icon, sheet: FileSpreadsheetIcon, slides: FileChartPieIcon, archive: FileZipIcon, terminal: FileTerminalIcon }
const colors: Partial<Record<FileKind, string>> = { code: 'var(--color-blue-500)', image: 'var(--color-violet-500)', audio: 'var(--color-pink-500)', video: 'var(--color-violet-500)', pdf: 'var(--color-red-500)', sheet: 'var(--color-green-600)', slides: 'var(--color-orange-500)', archive: 'var(--color-amber-600)' }

export function FileTypeIcon({ path, size = 15 }: { path: string; size?: number }) {
  const { kind } = fileType(path)
  return <HugeiconsIcon icon={icons[kind]} size={size} style={{ color: colors[kind] }} data-file-kind={kind} aria-hidden="true" />
}
