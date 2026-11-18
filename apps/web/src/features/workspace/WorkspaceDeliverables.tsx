/**
 * [INPUT]: 显式产物完整列表、来源会话、文件入口与页面注入的产物卡片。
 * [OUTPUT]: 在应用内工作区以双列卡片展示全部文件与网址，只显示图标和名称；复用聊天卡片及其三点操作菜单。
 * [POS]: WorkspacePanel 文件面板的临时总览；不读取目录或持久化产物，不跨 feature 引用卡片。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
import type { ReactNode } from 'react'
import { useTranslation } from 'react-i18next'
import type { SessionDeliverable } from '@monkeyai/protocol'
import { Button } from '@monkeyai/ui/components/button'
import type { FileOrigin, OpenWorkspaceFile } from '@/shared/workspace-reference'

export function WorkspaceDeliverables({ items, origin, onOpenFile, renderItem }: {
  items: readonly SessionDeliverable[]
  origin: FileOrigin
  onOpenFile: OpenWorkspaceFile
  renderItem(item: SessionDeliverable, origin: FileOrigin): ReactNode
}) {
  const { t } = useTranslation()
  return <section className="workspace-deliverables flex h-full min-h-0 flex-col" aria-label={t('deliverables.label')}>
    <div className="flex shrink-0 items-center justify-between gap-3 border-b border-border px-4 py-3">
      <h2 className="text-sm font-medium">{t('deliverables.label')}</h2>
      <Button variant="ghost" size="sm" onClick={() => onOpenFile('.', { kind: 'directory', origin })}>{t('workspace.fileTree.all')}</Button>
    </div>
    <div className="workspace-deliverables-scroll min-h-0 flex-1 overflow-y-auto p-4">
      <ul className="deliverables-list attachment-grid">
        {items.map(item => <li key={item.id} className="workspace-deliverable min-w-0">{renderItem(item, origin)}</li>)}
      </ul>
    </div>
  </section>
}
