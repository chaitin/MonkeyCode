/**
 * [INPUT]: 服务端个人连接器展示修订审核状态。 依赖连接器目录、可用凭证规则和资源头像；业务操作与默认开关由分区注入。
 * [OUTPUT]: 导出 ConnectorCatalogItem 与 ConnectorCatalogEntry；标签位于说明下方，卡片说明最多两行，列表一行；页脚区分创建者与访问操作。
 * [POS]: 连接器专用目录条目，只读取目录快照。列表可用空工具数组占位，此时通过详情入口按需查看工具。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
import { DraftStatus } from '../ResourceReviews'
import type { ReactNode } from 'react'
import { useTranslation } from 'react-i18next'
import { HugeiconsIcon } from '@hugeicons/react'
import { McpServerIcon } from '@hugeicons/core-free-icons'
import { Button } from '@monkeyai/ui/components/button'
import type { McpServer, ServerConnector } from '@/features/settings/store'
import { availableCredentials } from '@/features/settings/connector-context'
import { ResourceAvatar } from '@/features/settings/ResourceAvatar'
import { resourceSharingSummary } from '@/features/settings/resources'
import { ResourceOwner } from '../ResourceList'
import './connector-catalog.css'

export type ConnectorCatalogEntry = { kind: 'server'; connector: ServerConnector } | { kind: 'local'; server: McpServer }

export function ConnectorCatalogItem({ entry, tags, actions, toggle, onOpen }: {
  entry: ConnectorCatalogEntry
  tags?: ReactNode
  actions: ReactNode
  toggle: ReactNode
  onOpen(): void
}) {
  const { t } = useTranslation()
  const connector = entry.kind === 'server' ? entry.connector : undefined
  const local = entry.kind === 'local' ? entry.server : undefined
  const name = connector?.name ?? local!.name
  const description = connector?.description ?? (local?.transport === 'stdio' ? local.command : local?.url)
  const sharing = connector && resourceSharingSummary(connector, t)
  const independent = connector?.authorization_mode === 'independent'
  const credentials = connector ? availableCredentials(connector).length : 0
  const authorization = connector?.authorization_mode === 'centralized' && connector.authorization_status !== 'authorized' && connector.authorization_status !== 'not_required' ? connector.authorization_status : undefined
  const fallback = <HugeiconsIcon icon={McpServerIcon} size={22} strokeWidth={1.6} />
  return <li className="connector-resource" data-resource-row>
    <span className="connector-resource-icon" aria-hidden="true">
      {connector ? <ResourceAvatar kind="connector" id={connector.id} path={connector.icon_path} className="size-full object-contain" fallback={fallback} /> : fallback}
    </span>
    <div className="connector-resource-identity">
      <h3 className="connector-resource-name"><Button variant="link" className="connector-resource-open" aria-label={name} title={name} onClick={onOpen}>{name}</Button></h3>
      {connector && <DraftStatus id={connector.id} name={name} />}
      {authorization && <span className="connector-resource-status">{t('settings.tools.authStatus.' + authorization, { defaultValue: authorization })}</span>}
    </div>
    {(description || tags) && <div className="connector-resource-content">
      {description && <p className="connector-resource-description line-clamp-2" data-local={Boolean(local) || undefined}>{description}</p>}
      {tags && <div className="connector-resource-tags">{tags}</div>}
    </div>}
    <div className="connector-resource-actions">{actions}</div>
    <div className="connector-resource-footer">
      <div className="connector-resource-owner">
        {connector ? <ResourceOwner user={connector.user} /> : <span>{t('settings.tools.local')}</span>}
        {sharing && <span className="connector-resource-sharing" title={sharing}>{sharing}</span>}
      </div>
      <div className="connector-resource-access">
        {independent ? <Button variant={credentials ? 'link' : 'secondary'} size="sm" className="connector-resource-credentials" data-needs-setup={!credentials || undefined} aria-label={t('settings.tools.catalog.credentialsFor', { name })} onClick={onOpen}>
          {t(credentials ? 'settings.tools.catalog.availableCredentials' : 'settings.tools.catalog.configure', { count: credentials })}
        </Button> : connector && <Button variant="link" size="sm" className="connector-resource-tools" aria-label={t('settings.tools.catalog.toolsFor', { name })} onClick={onOpen}>
          {connector.tools?.length ? t('settings.tools.toolCount', { count: connector.tools.length }) : t('settings.tools.availableTools')}
        </Button>}
      </div>
      <div className="connector-resource-default">{toggle}</div>
    </div>
  </li>
}
