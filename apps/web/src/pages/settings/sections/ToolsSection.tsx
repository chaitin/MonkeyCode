/**
 * [INPUT]: 依赖设置仓库的连接器目录、资源偏好（连接器按 connectorServerKey 记）和本地 MCP 配置。
 * [OUTPUT]: 导出 ToolsSection，组合连接器列表，实际命令和地址可复制；启用前引导补齐独立授权凭证。
 * [POS]: 设置页的连接器分区；凭证与工具交给 ConnectorAccess 展示。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
import { availableCredentials, connectionDefaultEnabled } from '@/features/settings/connector-context'
import { useEffect, useMemo, useState } from 'react'
import { useTranslation } from 'react-i18next'
import { McpServerIcon } from '@hugeicons/core-free-icons'
import { connectorServerKey } from '@monkeyai/protocol'
import { Badge } from '@monkeyai/ui/components/badge'
import { Button } from '@monkeyai/ui/components/button'
import { DropdownMenuItem } from '@monkeyai/ui/components/dropdown-menu'
import { useAuth } from '@/entities/account/store'
import { useSettings, type McpServer, type ServerConnector } from '@/features/settings/store'
import { ResourceToggle } from '@/features/settings/ResourceToggle'
import { resourceSharingSummary, resourceCategory } from '@/features/settings/resources'
import { resourceSearchText } from '@/features/settings/localized'
import { useResourceLibrary, type ResourceLibraryEntry } from '@/features/settings/resource-library'
import { ResourceGroup } from '../ResourceGroup'
import { TagBadges } from '../TagFilter'
import { ResourceCreateButton, ResourceList, ResourcePage, ResourceRow } from '../ResourceList'
import { ResourceActions, ResourceDeleteDialog, ResourceDialog } from '../ResourceEditor'
import { RestartBanner, SectionHint, SectionLoading, useSettingsData } from '../shared'
import { ConnectorDialog } from './ConnectorDialogs'
import { ConnectorToolsDialog } from './ConnectorAccess'
import { useLocalMcpTest, useServerConnectorTest } from './ConnectionTest'
import { LocalToolDialog } from './LocalToolDialog'
import { ResourceSharingDialog } from './ResourceSharingDialog'

type ToolEntry = { kind: 'server'; connector: ServerConnector } | { kind: 'local'; server: McpServer }

export function ToolsSection() {
  const { t } = useTranslation()
  const userId = useAuth(s => s.account?.user.id)
  const { config, loading, error } = useSettingsData()
  const saveMcp = useSettings(s => s.saveMcp)
  const setResourceEnabled = useSettings(s => s.setResourceEnabled)
  const testLocal = useLocalMcpTest(), testServer = useServerConnectorTest()
  const [editing, setEditing] = useState<{ id: string | null } | null>(null), [deleting, setDeleting] = useState<ServerConnector | null>(null)
  const [localEditing, setLocalEditing] = useState<{ server: McpServer | null } | null>(null), [localDeleting, setLocalDeleting] = useState<McpServer | null>(null)
  const [tools, setTools] = useState<{ connector: ServerConnector; enable?: boolean } | null>(null)
  const [sharingId, setSharingId] = useState<string | null>(null)
  const sharing = config?.server.connectors.find(c => c.id === sharingId && c.ownership_type === 'user' && c.user?.id === userId)
  useEffect(() => { if (sharingId && config && !sharing) setSharingId(null) }, [sharingId, config, sharing])
  useEffect(() => { if (tools && config && !config.server.connectors.some(c => c.id === tools.connector.id)) setTools(null) }, [tools, config])
  const entries = useMemo<ResourceLibraryEntry<ToolEntry>[]>(() => [
    ...(config?.server.connectors ?? []).map(connector => ({
      id: 'server/' + connector.id, name: connector.name, category: resourceCategory(connector, userId),
      search: [resourceSearchText(connector), connector.user?.name, ...(connector.tools ?? []).map(tool => tool.name)].filter(Boolean).join(' '),
      defaultUse: config?.resourcePreferences.enabled['mcp/' + connectorServerKey(connector.id)] ?? connectionDefaultEnabled(connector, config?.resourcePreferences.connector_bindings), tags: connector.tags, value: { kind: 'server' as const, connector },
    })),
    ...(config?.mcp ?? []).map(server => ({
      id: 'local/' + server.name, name: server.name, category: 'mine' as const, search: [server.command, server.url].filter(Boolean).join(' '),
      defaultUse: config?.resourcePreferences.enabled['mcp/' + server.name] ?? server.enabled !== false, value: { kind: 'local' as const, server },
    })),
  ], [config?.server.connectors, config?.mcp, config?.resourcePreferences.enabled, userId])
  const library = useResourceLibrary(entries)
  const category = library.category
  const getTags = useSettings(s => s.getConnectorTags)
  if (loading && !config) return <SectionLoading />
  if (!config) return <SectionHint>{error ?? t('settings.common.loadError')}</SectionHint>
  return <ResourcePage>
    <RestartBanner />
    <ResourceGroup library={library} searchLabel={t('settings.tools.search')} defaults loadTags={getTags}
      actions={category === 'mine' && <>
        <Button size="sm" variant="outline" onClick={() => setLocalEditing({ server: null })}>{t('settings.tools.addLocal')}</Button>
        <ResourceCreateButton label={t('settings.tools.addTitle')} onClick={() => setEditing({ id: null })} />
      </>}>
      <ResourceList label={t('settings.sections.tools')} defaults empty={!library.total}>
        {library.visible.map(({ id, value }) => {
          if (value.kind === 'local') {
            const server = value.server
            return <ResourceRow key={id} icon={McpServerIcon} name={server.name}
              badges={<Badge variant="outline">{t('settings.tools.local')}</Badge>}
              description={<span className="select-text">{server.transport === 'stdio' ? server.command : server.url}</span>}
              metadata={t(server.transport === 'stdio' ? 'settings.tools.stdio' : 'settings.tools.http')}
              onOpen={() => setLocalEditing({ server })}
              actions={<>
                <ResourceActions name={server.name} onEdit={() => setLocalEditing({ server })} onDelete={() => setLocalDeleting(server)}>
                  <DropdownMenuItem onClick={() => void testLocal(server)}>{t('settings.tools.test')}</DropdownMenuItem>
                </ResourceActions>
                <ResourceToggle id={'mcp/' + server.name} name={server.name} defaultEnabled={server.enabled !== false} size="default" />
              </>}
            />
          }
          const connector = value.connector
          return <ResourceRow key={id} icon={McpServerIcon} image={{ kind: 'connector', id: connector.id, path: connector.icon_path }} name={connector.name} description={connector.description} user={connector.user ?? null} onOpen={() => setTools({ connector })}
            badges={<>
              <Badge variant="secondary">{connector.authorization_mode === 'independent' ? t('settings.credentials.count', { count: connector.credentials?.filter(c => c.authorization_status !== 'revoked').length ?? 0 }) : t('settings.tools.authStatus.' + connector.authorization_status, { defaultValue: connector.authorization_status ?? '' })}</Badge>
              {category === 'team' && <TagBadges tags={connector.tags ?? []} onSelect={id => library.changeTags([id])} />}
            </>}
            metadata={[
              connector.authorization_mode === 'independent' ? '' : t('settings.tools.toolCount', { count: connector.tools?.length ?? 0 }),
              resourceSharingSummary(connector, t),
            ].filter(Boolean).join(' · ')}
            actions={<>
              <ResourceActions name={connector.name}
                onEdit={category === 'mine' ? () => setEditing({ id: connector.id }) : undefined}
                onShare={connector.ownership_type === 'user' && connector.user?.id === userId ? () => setSharingId(connector.id) : undefined}
                onDelete={category === 'mine' ? () => setDeleting(connector) : undefined}>
                <DropdownMenuItem onClick={() => setTools({ connector })}>{t(connector.authorization_mode === 'independent' ? 'settings.credentials.manage' : 'settings.tools.availableTools')}</DropdownMenuItem>
                {connector.authorization_mode === 'none' && <DropdownMenuItem onClick={() => void testServer(connector)}>{t('settings.tools.test')}</DropdownMenuItem>}
              </ResourceActions>
              <ResourceToggle id={'mcp/' + connectorServerKey(connector.id)} name={connector.name} defaultEnabled={connectionDefaultEnabled(connector, config.resourcePreferences.connector_bindings)} size="default" beforeEnable={async () => {
                if (connector.authorization_mode !== 'independent' || availableCredentials(connector).length) return true
                // 固定关闭偏好，避免新增唯一凭证后默认规则提前启用连接器。
                if (config.resourcePreferences.enabled['mcp/' + connectorServerKey(connector.id)] !== false) await setResourceEnabled('mcp/' + connectorServerKey(connector.id), false)
                setTools({ connector, enable: true })
                return false
              }} />
            </>}
          />
        })}
      </ResourceList>
    </ResourceGroup>
    {editing && <ConnectorDialog key={editing.id ?? 'new'} id={editing.id} onClose={() => setEditing(null)} />}
    {sharing && <ResourceSharingDialog key={sharing.id} resource={{ kind: 'connector', id: sharing.id, name: sharing.name }} onClose={() => setSharingId(null)} />}
    {deleting && <ResourceDeleteDialog key={deleting.id} kind="connector" item={deleting} onClose={() => setDeleting(null)} />}
    {tools && <ConnectorToolsDialog key={tools.connector.id} connector={tools.connector} onClose={() => setTools(null)}
      onEnable={tools.enable ? () => setResourceEnabled('mcp/' + connectorServerKey(tools.connector.id), true) : undefined} />}
    {localEditing && <LocalToolDialog key={localEditing.server?.name ?? 'new'} server={localEditing.server} onClose={() => setLocalEditing(null)}
      onSave={server => saveMcp(localEditing.server ? config.mcp.map(item => item.name === localEditing.server!.name ? server : item) : [...config.mcp, server])} />}
    {localDeleting && <ResourceDialog title={t('settings.resources.deleteTitle', { name: localDeleting.name })} description={t('settings.tools.deleteLocalHint')} destructive
      onClose={() => setLocalDeleting(null)} onSave={() => saveMcp(config.mcp.filter(item => item.name !== localDeleting.name))} />}
  </ResourcePage>
}
