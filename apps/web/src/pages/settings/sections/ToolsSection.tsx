import { connectionDefaultEnabled } from '@/features/settings/connector-context'
import { useEffect, useState } from 'react'
import { useTranslation } from 'react-i18next'
import { McpServerIcon } from '@hugeicons/core-free-icons'
import { Badge } from '@monkeyai/ui/components/badge'
import { DropdownMenuItem } from '@monkeyai/ui/components/dropdown-menu'
import { useAuth } from '@/entities/account/store'
import { useSettings, type ServerConnector } from '@/features/settings/store'
import { ResourceToggle } from '@/features/settings/ResourceToggle'
import { groupResources, RESOURCE_CATEGORIES } from '@/features/settings/resources'
import { ResourceGroup } from '../ResourceGroup'
import { ResourceCreateButton, ResourceList, ResourcePage, ResourceRow } from '../ResourceList'
import { ResourceActions, ResourceDeleteDialog } from '../ResourceEditor'
import { RestartBanner, SectionHint, SectionLoading, useSettingsData } from '../shared'
import { ConnectorDialog } from './ConnectorDialogs'
import { ConnectorToolsDialog } from './ConnectorAccess'
import { LocalToolsSection } from './LocalToolsSection'
import { ResourceSharingDialog } from './ResourceSharingDialog'

export function ToolsSection() {
  const { t } = useTranslation()
  const userId = useAuth((s) => s.account?.user.id)
  const { config, loading, error } = useSettingsData()
  const [editing, setEditing] = useState<{ id: string | null } | null>(null), [deleting, setDeleting] = useState<ServerConnector | null>(null)
  const [tools, setTools] = useState<ServerConnector | null>(null)
  const [sharingId, setSharingId] = useState<string | null>(null)
  const sharing = config?.server.connectors.find(c => c.id === sharingId && c.ownership_type === 'user' && c.user?.id === userId)
  useEffect(() => { if (sharingId && config && !sharing) setSharingId(null) }, [sharingId, config, sharing])
  useEffect(() => { if (tools && config && !config.server.connectors.some(c => c.id === tools.id)) setTools(null) }, [tools, config])
  if (loading && !config) return <SectionLoading />
  if (!config) return <SectionHint>{error ?? t('settings.common.loadError')}</SectionHint>
  const groups = groupResources(config.server.connectors, userId)
  return (
    <ResourcePage>
      <SectionHint>{t('settings.liveResources.defaultsHint')}</SectionHint>
      <RestartBanner />
      {RESOURCE_CATEGORIES.map((category) => (
        <ResourceGroup
          key={category}
          category={category}
          empty={!groups[category].length}
          actions={
            category === 'mine' && (
              <ResourceCreateButton label={t('settings.tools.addTitle')} onClick={() => setEditing({ id: null })} />
            )
          }
        >
          <ResourceList>
            {groups[category].map((connector) => (
              <ResourceRow
                key={connector.id}
                icon={McpServerIcon}
                name={connector.name}
                onOpen={() => setTools(connector)}
                badges={
                  <>
                    <ResourceToggle id={'mcp/' + connector.runtimeName} name={connector.name} defaultEnabled={connectionDefaultEnabled(connector)} />
                    <Badge variant="secondary">{connector.authorization_mode === 'independent' ? t('settings.credentials.count', { count: connector.credentials?.filter(c => c.authorization_status !== 'revoked').length ?? 0 }) : t('settings.tools.authStatus.' + connector.authorization_status, { defaultValue: connector.authorization_status ?? '' })}</Badge>
                  </>
                }
                metadata={[
                  connector.authorization_mode === 'independent' ? '' : t('settings.tools.toolCount', { count: connector.tools?.length ?? 0 }),
                  connector.shared_users?.length ? t('settings.resources.sharing.shared', { count: connector.shared_users.length }) : '',
                ].filter(Boolean).join(' · ')}
                actions={
                  <ResourceActions
                    name={connector.name}
                    onEdit={category === 'mine' ? () => setEditing({ id: connector.id }) : undefined}
                    onShare={connector.ownership_type === 'user' && connector.user?.id === userId ? () => setSharingId(connector.id) : undefined}
                    onDelete={category === 'mine' ? () => setDeleting(connector) : undefined}
                  >
                    <DropdownMenuItem onClick={() => setTools(connector)}>{t(connector.authorization_mode === 'independent' ? 'settings.credentials.manage' : 'settings.tools.availableTools')}</DropdownMenuItem>
                  </ResourceActions>
                }
              />
            ))}
          </ResourceList>
        </ResourceGroup>
      ))}
      <details className="rounded-xl border">
        <summary className="cursor-pointer px-4 py-3 text-sm font-medium">{t('settings.tools.local')}</summary>
        <div className="border-t p-4">
          <LocalToolsSection />
        </div>
      </details>
      {editing && <ConnectorDialog key={editing.id ?? 'new'} id={editing.id} onClose={() => setEditing(null)} />}
      {sharing && <ResourceSharingDialog key={sharing.id} resource={{ kind: 'connector', id: sharing.id, name: sharing.name }} onClose={() => setSharingId(null)} />}
      {deleting && <ResourceDeleteDialog key={deleting.id} kind="connector" item={deleting} onClose={() => setDeleting(null)} />}
      {tools && <ConnectorToolsDialog key={tools.id} connector={tools} onClose={() => setTools(null)} />}

    </ResourcePage>
  )
}
