/**
 * [INPUT]: 明确交付列表、设备目标与页面注入的文件、浏览器和草稿追加入口。
 * [OUTPUT]: 独立放大的柔和底色文件卡片与彩色分类图标，按内容定宽并全部单行横排，支持横向滚动与纵向滚轮转换，首尾交回对话滚动；悬停或聚焦加轻阴影并显示右下优先、碰边转左下的三点菜单，仅提供打开文件夹、添加到对话框和复制路径。
 * [POS]: 复用公共菜单和文件预览；本机无设备引用时沿用 file URL 附件，远程不回退本机路径；添加只改草稿，菜单关闭后再聚焦输入框。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
import { useEffect, useRef } from 'react'
import { useTranslation } from 'react-i18next'
import { HugeiconsIcon } from '@hugeicons/react'
import { Copy01Icon, Link01Icon, FolderOpenIcon, MessageAdd01Icon, MoreHorizontalIcon } from '@hugeicons/core-free-icons'
import { deviceFileKey, sameDevice, type SessionDeliverable, type SessionDelivery } from '@monkeyai/protocol'
import { toast } from 'sonner'
import { Button } from '@monkeyai/ui/components/button'
import type { OpenWorkspaceFile } from '@/shared/workspace-reference'
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger } from '@monkeyai/ui/components/dropdown-menu'
import { host, windowTarget } from '@/services/host'
import { notifyError } from '@/shared/notify-error'
import { parentDirectory, workspaceAbsolutePath, workspaceRelativePath } from '@/shared/workspace-path'
import { FileTypeIcon } from '@/shared/FileTypeIcon'
import '@/shared/ui/attachment-card.css'
import type { ComposerHandle } from './composer-types'
import { deliverableMode, deliveredItems } from './deliverables'
import './deliverables.css'

type CardActions = {
  sessionId: string
  cwd: string
  onOpenFile?: OpenWorkspaceFile
  onOpenBrowser?: (url: string) => void
  onAddToChat?: ComposerHandle['insertMessage']
}

export function DeliverableCards({ deliveries, ...actions }: CardActions & { deliveries: SessionDelivery[] }) {
  const { t } = useTranslation()
  const row = useRef<HTMLDivElement>(null)
  const items = deliveredItems(deliveries)
  useEffect(() => {
    const el = row.current
    if (!el) return
    const onWheel = (event: WheelEvent) => {
      if (event.defaultPrevented || event.ctrlKey || event.shiftKey || Math.abs(event.deltaX) > Math.abs(event.deltaY)) return
      const max = el.scrollWidth - el.clientWidth
      if (max <= 0) return
      const delta = event.deltaY * (event.deltaMode === 1 ? 20 : event.deltaMode === 2 ? el.clientWidth : 1)
      const next = Math.max(0, Math.min(max, el.scrollLeft + delta))
      if (next === el.scrollLeft) return
      event.preventDefault()
      el.scrollLeft = next
    }
    // 直接注册非被动监听，转换滚轮时才能阻止对话同时上下滚动。
    el.addEventListener('wheel', onWheel, { passive: false })
    return () => el.removeEventListener('wheel', onWheel)
  }, [items.length])
  if (!items.length) return null
  return <section className="deliverables" aria-label={t('deliverables.label')}>
    <div ref={row} className="deliverables-list attachment-grid" tabIndex={0}>
      {items.map(item => <DeliverableCard key={item.id} item={item} {...actions} />)}
    </div>
  </section>
}

function DeliverableCard({ item, sessionId, cwd, onOpenFile, onOpenBrowser, onAddToChat }: CardActions & { item: SessionDeliverable }) {
  const { t } = useTranslation()
  const addAfterClose = useRef<'none' | 'pending' | 'done'>('none')
  const target = windowTarget()
  const unavailable = item.kind === 'url' && item.loopback && target?.transport === 'relay'
  const label = unavailable ? t('deliverables.remoteLoopback') : item.target
  const path = item.kind === 'file' ? workspaceAbsolutePath(item.target, cwd) : item.target
  const relative = item.kind === 'file' ? workspaceRelativePath(item.target, cwd) : null
  const reveal = item.kind === 'file' && host.kind === 'electron' && target?.transport === 'local' && item.fileRef && sameDevice(item.fileRef, target)
  const matchesTarget = !item.fileRef || !target || sameDevice(item.fileRef, target)
  const canOpenFolder = item.kind === 'file' && matchesTarget && (reveal || relative !== null && Boolean(onOpenFile))
  const name = path.replaceAll('\\', '/').split('/').at(-1) || item.title
  const attachment = item.kind !== 'file' ? null
    : item.fileRef ? { name, uri: 'device-file:' + deviceFileKey(item.fileRef), fileRef: item.fileRef }
    : host.kind === 'electron' && target?.transport !== 'relay' ? { name, uri: localFileUri(path) }
    : null
  const canAddToChat = Boolean(onAddToChat && (item.kind === 'url' || attachment))
  const content = <><span className="attachment-card-preview">{item.kind === 'url' ? <HugeiconsIcon icon={Link01Icon} size={24} aria-hidden="true" /> : <FileTypeIcon path={item.target} size={24} variant="attachment" />}</span><span className="deliverable-title attachment-card-title">{item.title}</span></>
  const openFolder = () => {
    if (!canOpenFolder) return
    if (reveal) void host.revealInFolder(path).catch(error => notifyError(error))
    else if (relative !== null) onOpenFile?.(parentDirectory(relative) || '.', { kind: 'directory', origin: { sessionId, cwd } })
  }
  const copyPath = () => {
    void Promise.resolve().then(() => navigator.clipboard.writeText(path))
      .then(() => toast.success(t('files.pathCopied')), () => toast.error(t('files.reference.copyFailed')))
  }
  return <div className="deliverable">
    <div className="deliverable-card attachment-card">
      {item.kind === 'url' && !unavailable && onOpenBrowser
        ? <a href={item.target} title={label} className="deliverable-link attachment-card-content" onClick={event => { event.preventDefault(); onOpenBrowser(item.target) }}>{content}</a>
        : <Button type="button" variant="ghost" size="sm" className="deliverable-link attachment-card-content" title={label} disabled={unavailable || !onOpenFile || item.kind === 'url'} onClick={() => onOpenFile?.(item.target, { label: item.title, fileRef: item.fileRef, origin: { sessionId, cwd }, mode: deliverableMode(item) })}>{content}</Button>}
      <DropdownMenu onOpenChange={open => { if (open) addAfterClose.current = 'none' }} onOpenChangeComplete={open => {
        if (!open && addAfterClose.current === 'pending') {
          addAfterClose.current = 'done'
          if (item.kind === 'url') onAddToChat?.(item.target, [])
          else if (attachment) onAddToChat?.('', [attachment])
        }
      }}>
        <DropdownMenuTrigger render={<Button type="button" variant="ghost" size="icon-xs" className="deliverable-more attachment-card-action" aria-label={t('deliverables.actions', { title: item.title })} title={t('deliverables.more')} />}>
          <HugeiconsIcon icon={MoreHorizontalIcon} size={18} aria-hidden="true" />
        </DropdownMenuTrigger>
        <DropdownMenuContent side="bottom" align="start" className="deliverable-menu" finalFocus={() => addAfterClose.current === 'none'}>
          <DropdownMenuItem disabled={!canOpenFolder} onClick={openFolder}><HugeiconsIcon icon={FolderOpenIcon} size={16} />{t('deliverables.openFolder')}</DropdownMenuItem>
          <DropdownMenuItem disabled={!canAddToChat} onClick={() => { addAfterClose.current = 'pending' }}><HugeiconsIcon icon={MessageAdd01Icon} size={16} />{t('deliverables.addToChat')}</DropdownMenuItem>
          <DropdownMenuItem onClick={copyPath}><HugeiconsIcon icon={Copy01Icon} size={16} />{t('files.reference.copy')}</DropdownMenuItem>
        </DropdownMenuContent>
      </DropdownMenu>
    </div>
    {unavailable && <small>{t('deliverables.remoteLoopback')}</small>}
  </div>
}

function localFileUri(path: string): string {
  const normalized = path.replaceAll('\\', '/')
  const encoded = normalized.split('/').map((part, index) => index === 0 && /^[a-z]:$/i.test(part) ? part : encodeURIComponent(part)).join('/')
  return `file:${normalized.startsWith('//') ? '' : normalized.startsWith('/') ? '//' : '///'}${encoded}`
}
