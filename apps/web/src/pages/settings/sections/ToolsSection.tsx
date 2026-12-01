/**
 * [INPUT]: 个人连接器新建入口显示管理员禁用状态，本机入口独立。账号连接器保留服务端编号以匹配审核清单。 依赖当前资源的成员写入策略。 依赖设置仓库的连接器目录、资源偏好（连接器按 connectorServerKey 记）和本地 MCP 配置。
 * [OUTPUT]: 通过共享页头展示说明与操作；导出 ToolsSection，组合连接器卡片与列表，创建菜单合并个人与本机入口；访问配置与新对话默认值分开；实际命令和地址可复制；服务端连接器未明确选择时默认关闭，启用前引导补齐独立授权凭证。
 * [POS]: 设备身份缺少账号目录写权限时，目录编辑交给主窗口。设置页的连接器分区；内置知识库不进入连接器列表，由会话知识库入口独立选择；个人或本地连接器新建成功后显示未筛选的个人目录，凭证与工具交给 ConnectorAccess。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
import { availableCredentials } from '@/features/settings/connector-context'
import { ResourceReviewContext } from '../ResourceReviews'
import { useContext, useEffect, useMemo, useState } from 'react'
import { useTranslation } from 'react-i18next'
import { HugeiconsIcon } from '@hugeicons/react'
import { ArrowDown01Icon, LockKeyIcon, PlusSignIcon } from '@hugeicons/core-free-icons'
import { connectorServerKey, KNOWLEDGE_BASE_CONNECTOR_ID } from '@monkeyai/protocol'
import { Button } from '@monkeyai/ui/components/button'
import { DropdownMenu, DropdownMenuContent, DropdownMenuTrigger, DropdownMenuItem } from '@monkeyai/ui/components/dropdown-menu'
import { useAuth } from '@/entities/account/store'
import { useSettings, type McpServer, type ServerConnector } from '@/features/settings/store'
import { ResourceToggle } from '@/features/settings/ResourceToggle'
import { resourceCategory } from '@/features/settings/resources'
import { resourceSearchText } from '@/features/settings/localized'
import { useResourceLibrary, type ResourceLibraryEntry } from '@/features/settings/resource-library'
import { useResourcePolicy } from '../ResourcePolicy'
import { ResourceGroup } from '../ResourceGroup'
import { TagBadges } from '../TagFilter'
import { ResourceCatalogStatus, ResourceList, ResourcePage } from '../ResourceList'
import { ResourceActions, ResourceDeleteDialog, ResourceDialog } from '../ResourceEditor'
import { ManageInMain, RefreshResources, RestartBanner, useSettingsData } from '../shared'
import { ConnectorDialog } from './ConnectorDialogs'
import { ConnectorToolsDialog } from './ConnectorAccess'
import { useLocalMcpTest, useServerConnectorTest } from './ConnectionTest'
import { LocalToolDialog } from './LocalToolDialog'
import { ResourceSharingDialog } from './ResourceSharingDialog'
import { ConnectorCatalogItem, type ConnectorCatalogEntry } from './ConnectorCatalogItem'

export function ToolsSection() {
  const { canWrite, rule } = useResourcePolicy()
  const { t } = useTranslation()
  const userId = useAuth(s => s.account?.user.id)
  const { config, error, catalogReadOnly } = useSettingsData()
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
  const entries = useMemo<ResourceLibraryEntry<ConnectorCatalogEntry>[]>(() => [
    ...(config?.server.connectors ?? []).filter(connector => connector.id !== KNOWLEDGE_BASE_CONNECTOR_ID).map(connector => ({
      id: 'server/' + connector.id, resourceId: connector.id, name: connector.name, category: resourceCategory(connector, userId),
      search: [resourceSearchText(connector), connector.user?.name, ...(connector.tools ?? []).map(tool => tool.name)].filter(Boolean).join(' '),
      defaultUse: config?.resourcePreferences.enabled['mcp/' + connectorServerKey(connector.id)] ?? false, tags: connector.tags, value: { kind: 'server' as const, connector },
    })),
    ...(config?.mcp ?? []).map(server => ({
      id: 'local/' + server.name, name: server.name, category: 'mine' as const, search: [server.command, server.url].filter(Boolean).join(' '),
      defaultUse: config?.resourcePreferences.enabled['mcp/' + server.name] ?? server.enabled !== false, value: { kind: 'local' as const, server },
    })),
  ], [config?.server.connectors, config?.mcp, config?.resourcePreferences.enabled, userId])
  const { inventory: authorItems } = useContext(ResourceReviewContext)
  const library = useResourceLibrary(entries, authorItems)
  const category = library.category
  const getTags = useSettings(s => s.getConnectorTags)
  const actions = <>
    <RefreshResources kind="connector" />
    {catalogReadOnly ? <>
      <ManageInMain section="tools" />
      <Button size="sm" disabled={!config} onClick={() => setLocalEditing({ server: null })}>{t('settings.tools.addLocal')}</Button>
    </> : <DropdownMenu>
      <DropdownMenuTrigger render={<Button size="sm" disabled={!config} />}><HugeiconsIcon icon={PlusSignIcon} size={14} />{t('settings.tools.addTitle')}<HugeiconsIcon icon={ArrowDown01Icon} size={14} /></DropdownMenuTrigger>
      <DropdownMenuContent align="end">
        <DropdownMenuItem disabled={!canWrite} aria-description={rule?.write === 'deny' ? t('settings.resources.sharing.writeDenied') : undefined} onClick={() => setEditing({ id: null })}>
          {rule?.write === 'deny' && <HugeiconsIcon icon={LockKeyIcon} size={14} aria-hidden="true" />}{t('settings.tools.addTitle')}
        </DropdownMenuItem>
        <DropdownMenuItem onClick={() => setLocalEditing({ server: null })}>{t('settings.tools.addLocal')}</DropdownMenuItem>
      </DropdownMenuContent>
    </DropdownMenu>}
  </>
  if (!config) return <ResourcePage section="tools" actions={actions}>
    <ResourceCatalogStatus error={error} />
  </ResourcePage>
  return <ResourcePage section="tools" actions={actions}>
    <RestartBanner />
    <ResourceGroup library={library} searchLabel={t('settings.tools.search')} searchPlaceholder={t('settings.tools.listSearch')} defaults loadTags={getTags}>
      <ResourceList onEditDraft={canWrite && !catalogReadOnly ? id => setEditing({ id }) : undefined} label={t('settings.sections.tools')} empty={!library.total} emptyText={t(library.filtered ? 'settings.resources.noMatches' : 'settings.resources.empty.' + library.category)}>
        {library.visible.map(({ id, value }) => {
          if (value.kind === 'local') {
            const server = value.server
            return <ConnectorCatalogItem key={id} entry={value}
              onOpen={() => setLocalEditing({ server })}
              toggle={<ResourceToggle id={'mcp/' + server.name} name={server.name} defaultEnabled={server.enabled !== false} />}
              actions={<>
                <ResourceActions name={server.name} onEdit={() => setLocalEditing({ server })} onDelete={() => setLocalDeleting(server)}>
                  <DropdownMenuItem onClick={() => void testLocal(server)}>{t('settings.tools.test')}</DropdownMenuItem>
                </ResourceActions>
              </>}
            />
          }
          const connector = value.connector
          return <ConnectorCatalogItem key={id} entry={value} onOpen={() => setTools({ connector })}
            tags={category === 'team' && Boolean(connector.tags?.length) && <TagBadges tags={connector.tags ?? []} onSelect={id => library.changeTags([id])} />}
            toggle={<ResourceToggle id={'mcp/' + connectorServerKey(connector.id)} name={connector.name} defaultEnabled={false} beforeEnable={() => {
              if (connector.authorization_mode !== 'independent' || availableCredentials(connector).length) return true
              setTools({ connector, enable: true })
              return false
            }} />}
            actions={<>
              <ResourceActions name={connector.name}
                onEdit={canWrite && !catalogReadOnly && category === 'mine' ? () => setEditing({ id: connector.id }) : undefined}
                onShare={connector.ownership_type === 'user' && connector.user?.id === userId ? () => setSharingId(connector.id) : undefined}
                onDelete={!catalogReadOnly && category === 'mine' ? () => setDeleting(connector) : undefined}>
                <DropdownMenuItem onClick={() => setTools({ connector })}>{t(connector.authorization_mode === 'independent' ? 'settings.credentials.manage' : 'settings.tools.availableTools')}</DropdownMenuItem>
                {connector.authorization_mode === 'none' && <DropdownMenuItem onClick={() => void testServer(connector)}>{t('settings.tools.test')}</DropdownMenuItem>}
              </ResourceActions>
            </>}
          />
        })}
      </ResourceList>
    </ResourceGroup>
    {editing && <ConnectorDialog key={editing.id ?? 'new'} id={editing.id} onCreated={library.showCreated} onClose={() => setEditing(null)} />}
    {sharing && <ResourceSharingDialog key={sharing.id} resource={{ kind: 'connector', id: sharing.id, name: sharing.name }} onClose={() => setSharingId(null)} />}
    {deleting && <ResourceDeleteDialog key={deleting.id} kind="connector" item={deleting} onClose={() => setDeleting(null)} />}
    {tools && <ConnectorToolsDialog key={tools.connector.id} connector={tools.connector} onClose={() => setTools(null)}
      onEnable={tools.enable ? () => setResourceEnabled('mcp/' + connectorServerKey(tools.connector.id), true) : undefined} />}
    {localEditing && <LocalToolDialog key={localEditing.server?.name ?? 'new'} server={localEditing.server} onCreated={library.showCreated} onClose={() => setLocalEditing(null)}
      onSave={server => saveMcp(localEditing.server ? config.mcp.map(item => item.name === localEditing.server!.name ? server : item) : [...config.mcp, server])} />}
    {localDeleting && <ResourceDialog title={t('settings.resources.deleteTitle', { name: localDeleting.name })} description={t('settings.tools.deleteLocalHint')} destructive
      onClose={() => setLocalDeleting(null)} onSave={() => saveMcp(config.mcp.filter(item => item.name !== localDeleting.name))} />}
  </ResourcePage>
}
