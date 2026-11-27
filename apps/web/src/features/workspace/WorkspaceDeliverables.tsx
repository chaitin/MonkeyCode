/**
 * [INPUT]: 显式产物完整列表、来源会话与页面注入的产物行。
 * [OUTPUT]: 居中展示可折叠的产物数量与文件行，保留预览和三点菜单。
 * [POS]: WorkspacePanel 文件面板的临时总览；不读取目录或持久化产物，不跨 feature 引用卡片。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
import type { ReactNode } from 'react'
import { useTranslation } from 'react-i18next'
import type { SessionDeliverable } from '@monkeyai/protocol'
import type { FileOrigin } from '@/shared/workspace-reference'

export function WorkspaceDeliverables({ items, origin, renderItem }: {
  items: readonly SessionDeliverable[]
  origin: FileOrigin
  renderItem(item: SessionDeliverable, origin: FileOrigin): ReactNode
}) {
  const { t } = useTranslation()
  return <section className="workspace-deliverables flex h-full min-h-0 flex-col" aria-label={t('deliverables.label')}>
    <div className="workspace-deliverables-scroll flex min-h-0 flex-1 flex-col overflow-y-auto">
      <details key={items[0]?.id} className="workspace-deliverables-column" open>
        <summary className="workspace-deliverables-label">{t('deliverables.artifacts', { count: items.length })}</summary>
        <ul className="deliverables-list attachment-grid">
          {items.map(item => <li key={item.id} className="workspace-deliverable min-w-0">{renderItem(item, origin)}</li>)}
        </ul>
      </details>
    </div>
  </section>
}
