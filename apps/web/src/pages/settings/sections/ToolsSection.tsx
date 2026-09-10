import { useEffect, useRef, useState } from 'react'
import { useTranslation } from 'react-i18next'
import { McpServerIcon } from '@hugeicons/core-free-icons'
import { toast } from 'sonner'
import { Badge } from '@monkeyai/ui/components/badge'
import { Button } from '@monkeyai/ui/components/button'
import { DropdownMenuItem } from '@monkeyai/ui/components/dropdown-menu'
import { Spinner } from '@monkeyai/ui/components/spinner'
import { hostErrorMessage, useAuth } from '@/features/auth/store'
import { useSettings, type ServerConnector } from '@/features/settings/store'
import { groupResources, RESOURCE_CATEGORIES } from '@/features/settings/resources'
import { ResourceGroup } from '../ResourceGroup'
import { ResourceCreateButton, ResourceList, ResourcePage, ResourceRow } from '../ResourceList'
import { ResourceActions, ResourceDeleteDialog, ResourceDialog } from '../ResourceEditor'
import { RestartBanner, SectionHint, SectionLoading, useSettingsData } from '../shared'
import { ConnectorDialog, ProvidersDialog } from './ConnectorDialogs'
import { ConnectorAccessDialog, ConnectorToolsDialog } from './ConnectorAccess'
import { LocalToolsSection } from './LocalToolsSection'
import { ResourceSharingDialog } from './ResourceSharingDialog'

export function ToolsSection() {
  const { t } = useTranslation()
  const userId = useAuth((s) => s.account?.user.id)
  const { config, loading, error } = useSettingsData()
  const test = useSettings((s) => s.testConnector),
    revoke = useSettings((s) => s.setConnectorCredential)
  const [editing, setEditing] = useState<{ id: string | null } | null>(null),
    [deleting, setDeleting] = useState<ServerConnector | null>(null)
  const [access, setAccess] = useState<ServerConnector | null>(null),
    [tools, setTools] = useState<ServerConnector | null>(null),
    [revoking, setRevoking] = useState<ServerConnector | null>(null)
  const [providers, setProviders] = useState(false),
    [testing, setTesting] = useState<string | null>(null)
  const [sharingId, setSharingId] = useState<string | null>(null)
  const sharing = config?.server.connectors.find((connector) => connector.id === sharingId && connector.ownership_type === 'user' && connector.owner_user_id === userId)
  useEffect(() => {
    if (sharingId && config && !sharing) setSharingId(null)
  }, [sharingId, config, sharing])
  const inFlight = useRef(false)
  async function testConnection(connector: ServerConnector) {
    if (inFlight.current) return
    inFlight.current = true
    setTesting(connector.id)
    try {
      const result = await test(connector.id)
      toast.success(t('settings.tools.tested', { count: result.tool_count }))
    } catch (err) {
      toast.error(hostErrorMessage(err))
    } finally {
      inFlight.current = false
      setTesting(null)
    }
  }
  if (loading && !config) return <SectionLoading />
  if (!config) return <SectionHint>{error ?? t('settings.common.loadError')}</SectionHint>
  const groups = groupResources(config.server.connectors, userId)
  return (
    <ResourcePage>
      <RestartBanner />
      {RESOURCE_CATEGORIES.map((category) => (
        <ResourceGroup
          key={category}
          category={category}
          empty={!groups[category].length}
          actions={
            category === 'mine' && (
              <>
                <Button size="sm" variant="outline" onClick={() => setProviders(true)}>
                  {t('settings.tools.providers')}
                </Button>
                <ResourceCreateButton label={t('settings.tools.addTitle')} onClick={() => setEditing({ id: null })} />
              </>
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
                    {testing === connector.id && <Spinner />}
                    <Badge variant={connector.authorization_status === 'authorization_required' ? 'outline' : 'secondary'}>
                      {t('settings.tools.authStatus.' + connector.authorization_status, { defaultValue: connector.authorization_status })}
                    </Badge>
                  </>
                }
                metadata={[
                  t('settings.tools.toolCount', { count: connector.tools.length }),
                  connector.shared_users?.length ? t('settings.resources.sharing.shared', { count: connector.shared_users.length }) : '',
                ].filter(Boolean).join(' · ')}
                actions={
                  <ResourceActions
                    name={connector.name}
                    onEdit={category === 'mine' ? () => setEditing({ id: connector.id }) : undefined}
                    onShare={connector.ownership_type === 'user' && connector.owner_user_id === userId ? () => setSharingId(connector.id) : undefined}
                    onDelete={category === 'mine' ? () => setDeleting(connector) : undefined}
                  >
                    {connector.authorization_mode === 'independent' && (
                      <DropdownMenuItem onClick={() => setAccess(connector)}>{t('settings.tools.authentication')}</DropdownMenuItem>
                    )}
                    <DropdownMenuItem disabled={Boolean(testing) || connector.authorization_status === 'authorization_required'} onClick={() => void testConnection(connector)}>
                      {t('settings.tools.test')}
                    </DropdownMenuItem>
                    <DropdownMenuItem onClick={() => setTools(connector)}>{t('settings.tools.availableTools')}</DropdownMenuItem>
                    {connector.authorization_mode === 'independent' && connector.authorization_status === 'authorized' && (
                      <DropdownMenuItem onClick={() => setRevoking(connector)}>{t('settings.tools.revokeAuth')}</DropdownMenuItem>
                    )}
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
      {providers && <ProvidersDialog onClose={() => setProviders(false)} />}
      {access && <ConnectorAccessDialog key={access.id} connector={access} onClose={() => setAccess(null)} />}
      {tools && <ConnectorToolsDialog key={tools.id} connector={tools} onClose={() => setTools(null)} />}
      {revoking && (
        <ResourceDialog
          title={t('settings.tools.revokeAuth')}
          description={t('settings.tools.revokeAuthHint', { name: revoking.name })}
          submitLabel={t('settings.tools.revokeAuth')}
          successText={t('settings.tools.authRevoked')}
          destructive
          onClose={() => setRevoking(null)}
          onSave={() => revoke(revoking.id, null)}
        />
      )}
    </ResourcePage>
  )
}
