/**
 * [INPUT]: 明确交付列表、设备目标与页面注入的文件、浏览器和草稿追加入口。
 * [OUTPUT]: 提供页面可复用的柔和底色文件卡片与按产物类型配色的图标，网址使用绿色圆角描边地球，对话默认以整行卡片展示一项，淡色文字与小箭头的查看更多产物按钮显示完整数量并在对话右侧打开应用内工作区完整总览；默认显示淡边与轻阴影，悬停只在卡片外框换底色并去掉阴影，标题按钮不再重复高亮；三点入口在对话中常显，工作区悬停或聚焦时显示；菜单右下优先、碰边转左下，本机支持的文件可用系统默认应用打开，另提供打开文件夹、添加到草稿，并按产物类型复制链接或路径。
 * [POS]: 打开文件夹仅在本机文件管理器中定位文件，macOS 桌面端使用访达图标与名称；本机原生浏览器可用时 HTML 默认预览，远程和其他宿主保留原规则；本机无设备引用沿用 file URL 附件；添加只改草稿。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
import { useRef } from 'react'
import { useTranslation } from 'react-i18next'
import { HugeiconsIcon } from '@hugeicons/react'
import { AppleFinderIcon, ArrowRight01Icon, Copy01Icon, FolderOpenIcon, InternetIcon, LinkSquare01Icon, MessageAdd01Icon, MoreHorizontalIcon } from '@hugeicons/core-free-icons'
import { canOpenDocumentInDefaultApp } from '@monkeyai/host-bridge'
import { deviceFileKey, sameDevice, type SessionDeliverable, type SessionDelivery } from '@monkeyai/protocol'
import { toast } from 'sonner'
import { Button } from '@monkeyai/ui/components/button'
import type { OpenWorkspaceFile } from '@/shared/workspace-reference'
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuSeparator, DropdownMenuTrigger } from '@monkeyai/ui/components/dropdown-menu'
import { host, windowTarget } from '@/services/host'
import { notifyError } from '@/shared/notify-error'
import { workspaceAbsolutePath } from '@/shared/workspace-path'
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
  const items = deliveredItems(deliveries)
  if (!items.length) return null
  return <section className="deliverables" aria-label={t('deliverables.label')}>
    <div className="deliverables-list attachment-grid">
      {items.slice(0, 1).map(item => <DeliverableCard key={item.id} item={item} {...actions} />)}
    </div>
    {items.length > 1 && <Button type="button" variant="link" size="sm" className="deliverables-toggle" disabled={!actions.onOpenFile} onClick={() => actions.onOpenFile?.('.', { kind: 'directory', origin: { sessionId: actions.sessionId, cwd: actions.cwd }, deliverables: items })}><span>{t('deliverables.showAll', { count: items.length })}</span><HugeiconsIcon icon={ArrowRight01Icon} size={14} className="deliverables-toggle-chevron" aria-hidden="true" /></Button>}
  </section>
}

export function DeliverableCard({ item, sessionId, cwd, onOpenFile, onOpenBrowser, onAddToChat }: CardActions & { item: SessionDeliverable }) {
  const { t, i18n } = useTranslation()
  const addAfterClose = useRef<'none' | 'pending' | 'done'>('none')
  const target = windowTarget()
  const useFinder = host.kind === 'electron' && host.platform === 'darwin'
  const unavailable = item.kind === 'url' && item.loopback && target?.transport === 'relay'
  const htmlBrowser = host.kind === 'electron' && host.platform !== 'ohos' && Boolean(host.browser) && target?.transport !== 'relay'
  const label = unavailable ? t('deliverables.remoteLoopback') : item.target
  const path = item.kind === 'file' ? workspaceAbsolutePath(item.target, cwd) : item.target
  const canOpenFolder = item.kind === 'file' && host.kind === 'electron' && target?.transport !== 'relay'
    && (!item.fileRef || (target !== null && sameDevice(item.fileRef, target)))
  const name = path.replaceAll('\\', '/').split('/').at(-1) || item.title
  const attachment = item.kind !== 'file' ? null
    : item.fileRef ? { name, uri: 'device-file:' + deviceFileKey(item.fileRef), fileRef: item.fileRef }
    : host.kind === 'electron' && target?.transport !== 'relay' ? { name, uri: localFileUri(path) }
    : null
  const canAddToChat = Boolean(onAddToChat && (item.kind === 'url' || attachment))
  const content = <><span className="attachment-card-preview" data-icon-kind={item.kind === 'url' ? 'url' : /\.schema\.json$/i.test(item.target) ? 'schema' : undefined}>{item.kind === 'url' ? <HugeiconsIcon icon={InternetIcon} size={24} aria-hidden="true" /> : <FileTypeIcon path={item.target} size={24} variant="attachment" />}</span><span className="deliverable-title attachment-card-title">{item.title}</span></>
  const openFolder = () => {
    if (!canOpenFolder) return
    void host.revealInFolder(path).catch(error => notifyError(error))
  }
  const copyTarget = () => {
    void Promise.resolve().then(() => navigator.clipboard.writeText(path))
      .then(() => toast.success(i18n.t(item.kind === 'url' ? 'workspace.browser.copiedLink' : 'files.pathCopied')), () => toast.error(i18n.t('files.reference.copyFailed')))
  }
  return <div className="deliverable">
    <div className="deliverable-card attachment-card">
      {item.kind === 'url' && !unavailable && onOpenBrowser
        ? <a href={item.target} title={label} className="deliverable-link attachment-card-content" onClick={event => { event.preventDefault(); onOpenBrowser(item.target) }}>{content}</a>
        : <button type="button" className="deliverable-link attachment-card-content" title={label} disabled={unavailable || !onOpenFile || item.kind === 'url'} onClick={() => onOpenFile?.(item.target, { label: item.title, fileRef: item.fileRef, origin: { sessionId, cwd }, mode: deliverableMode(item, htmlBrowser) })}>{content}</button>}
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
          {canOpenFolder && host.openFileInDefaultApp && canOpenDocumentInDefaultApp(path) && <DropdownMenuItem onClick={() => void host.openFileInDefaultApp!(path).catch(error => notifyError(error))}><HugeiconsIcon icon={LinkSquare01Icon} size={16} />{t('deliverables.openDefault')}</DropdownMenuItem>}
          <DropdownMenuItem disabled={!canOpenFolder} onClick={openFolder}><HugeiconsIcon icon={useFinder ? AppleFinderIcon : FolderOpenIcon} size={16} />{t(useFinder ? 'deliverables.showInFinder' : 'deliverables.openFolder')}</DropdownMenuItem>
          <DropdownMenuSeparator />
          <DropdownMenuItem disabled={!canAddToChat} onClick={() => { addAfterClose.current = 'pending' }}><HugeiconsIcon icon={MessageAdd01Icon} size={16} />{t('deliverables.addToChat')}</DropdownMenuItem>
          <DropdownMenuItem onClick={copyTarget}><HugeiconsIcon icon={Copy01Icon} size={16} />{t(item.kind === 'url' ? 'workspace.browser.copyLink' : 'files.reference.copy')}</DropdownMenuItem>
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
