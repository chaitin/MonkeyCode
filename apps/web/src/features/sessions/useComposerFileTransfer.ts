/**
 * [INPUT]: 依赖 React 事件、宿主附件解析、上传忙碌引用，以及 composer 注入的接收条件和附件合并回调。
 * [OUTPUT]: 提供 useComposerFileTransfer，返回文件拖入状态、取消拖入动作与拖放、粘贴事件回调。
 * [POS]: ConversationComposer 的文件输入边界；非空文本交给原生粘贴，附件复用宿主解析，草稿写入仍归 composer。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
import { useEffect, useRef, useState, type ClipboardEvent, type DragEvent, type RefObject } from 'react'
import { useTranslation } from 'react-i18next'
import type { FileAttachment } from '@monkeyai/host-bridge'
import { ErrorCode } from '@monkeyai/protocol'
import { host } from '@/services/host'
import { notifyError } from '@/shared/notify-error'

// -- 文件拖放：受保护阶段 files 可能为空，必须按类型识别。 --
const hasFiles = (transfer: DataTransfer | null) => Boolean(transfer && Array.from(transfer.types).includes('Files'))

export function useComposerFileTransfer({ canDropFiles, pickingRef, addFiles }: {
  canDropFiles: () => boolean
  pickingRef: RefObject<boolean>
  addFiles: (resolve: () => Promise<FileAttachment[]>) => Promise<void>
}) {
  const { t } = useTranslation()
  const [draggingFiles, setDraggingFiles] = useState(false)
  const dragDepth = useRef(0)
  const resetDrag = () => {
    dragDepth.current = 0
    setDraggingFiles(false)
  }
  const cancelFileDrag = () => {
    if (!dragDepth.current) return false
    resetDrag()
    return true
  }
  useEffect(() => {
    const onDragOver = (event: globalThis.DragEvent) => {
      if (hasFiles(event.dataTransfer) && !event.defaultPrevented) {
        event.preventDefault()
        event.dataTransfer!.dropEffect = 'none'
      }
    }
    const onDrop = (event: globalThis.DragEvent) => {
      if (!hasFiles(event.dataTransfer)) return
      event.preventDefault()
      resetDrag()
    }
    const onEscape = (event: globalThis.KeyboardEvent) => { if (event.key === 'Escape') resetDrag() }
    // -- 拖到输入框外也禁止导航到本地文件；文字拖动保持原生行为。 --
    window.addEventListener('dragover', onDragOver)
    window.addEventListener('drop', onDrop)
    window.addEventListener('dragend', resetDrag)
    window.addEventListener('blur', resetDrag)
    window.addEventListener('keydown', onEscape)
    return () => {
      window.removeEventListener('dragover', onDragOver)
      window.removeEventListener('drop', onDrop)
      window.removeEventListener('dragend', resetDrag)
      window.removeEventListener('blur', resetDrag)
      window.removeEventListener('keydown', onEscape)
    }
  }, [])

  const onDragEnter = (event: DragEvent<HTMLDivElement>) => {
    if (!hasFiles(event.dataTransfer)) return
    event.preventDefault()
    if (!canDropFiles()) return
    dragDepth.current++
    setDraggingFiles(true)
  }
  const onDragOver = (event: DragEvent<HTMLDivElement>) => {
    if (!hasFiles(event.dataTransfer)) return
    event.preventDefault()
    event.dataTransfer.dropEffect = canDropFiles() ? 'copy' : 'none'
  }
  const onDragLeave = () => {
    if (!dragDepth.current) return
    dragDepth.current = Math.max(0, dragDepth.current - 1)
    if (!dragDepth.current) setDraggingFiles(false)
  }
  const onDrop = (event: DragEvent<HTMLDivElement>) => {
    if (!hasFiles(event.dataTransfer)) return
    event.preventDefault()
    event.stopPropagation()
    resetDrag()
    const files = Array.from(event.dataTransfer.files)
    if (!files.length || pickingRef.current) return
    if (host.kind !== 'electron') {
      notifyError(t('composer.attachmentDesktop'))
      return
    }
    void addFiles(() => {
      if (typeof host.resolveDroppedFiles !== 'function') throw new Error(ErrorCode.attachmentHostOutdated)
      return host.resolveDroppedFiles(files)
    })
  }
  const onPaste = (event: ClipboardEvent<HTMLTextAreaElement>) => {
    // -- Office 可同时提供文本和图片；有文本就保留原生插入、选区与撤销，空白也算文本。 --
    if (event.clipboardData.getData('text/plain')) return
    const files = Array.from(event.clipboardData.files)
    if (!files.length) return
    event.preventDefault()
    if (pickingRef.current) return
    if (host.kind !== 'electron') {
      notifyError(t('composer.attachmentDesktop'))
      return
    }
    void addFiles(() => {
      if (typeof host.resolvePastedFiles !== 'function') throw new Error(ErrorCode.attachmentHostOutdated)
      return host.resolvePastedFiles(files)
    })
  }
  return { draggingFiles, cancelFileDrag, onDragEnter, onDragOver, onDragLeave, onDrop, onPaste }
}
