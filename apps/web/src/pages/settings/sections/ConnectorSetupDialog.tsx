/**
 * [INPUT]: 依赖凭证配置请求、账号和路由作用域，以及设置中的连接器目录。
 * [OUTPUT]: 导出 ConnectorSetupDialog，在菜单外展示凭证配置并提交所选凭证。
 * [POS]: 工作台的凭证弹窗宿主；复用 ConnectorToolsDialog，切换账号或页面时取消请求。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
import { useEffect } from 'react'
import { useLocation } from 'react-router'
import { useAuth } from '@/entities/account/store'
import { useSettings } from '@/features/settings/store'
import { useLocalizedConfig } from '@/features/settings/useLocalized'
import { useConnectorSetup } from '@/features/settings/connector-setup'
import { ConnectorToolsDialog } from './ConnectorAccess'

export function ConnectorSetupDialog() {
  const request = useConnectorSetup(s => s.request), close = useConnectorSetup(s => s.close)
  const accountId = useAuth(s => s.account?.id)
  const { pathname } = useLocation()
  const config = useLocalizedConfig()
  const connector = config?.server.connectors.find(item => item.id === request?.connectorId)
  useEffect(() => () => close(), [accountId, pathname, close])
  useEffect(() => { if (request && config && !connector) close(request) }, [request, config, connector, close])
  if (!request || !connector) return null
  return <ConnectorToolsDialog key={connector.id} connector={connector} initialCredentialId={request.credentialId} requireCredential
    onClose={() => close(request)} onEnable={async credentialId => {
      if (!credentialId || useConnectorSetup.getState().request !== request) return
      await request.onEnable(credentialId)
    }} />
}
