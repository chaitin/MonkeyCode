/**
 * [INPUT]: 依赖草稿作用域、选择回调、凭证偏好写入与凭证弹窗请求。
 * [OUTPUT]: 提供 useDraftResourceChange，确认凭证后先落盘，再更新仍有效的草稿。
 * [POS]: 由草稿所属页面持有；关闭菜单不取消选择，切换草稿或关闭配置弹窗阻止迟到更新。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
import { useEffect, useRef } from 'react'
import type { ResourcePreferenceChange } from '@monkeyai/protocol'
import { useSettings } from '@/features/settings/store'
import { useConnectorSetup } from '@/features/settings/connector-setup'

export function useDraftResourceChange(scope: string, onChange: (change: ResourcePreferenceChange) => void) {
  const rememberCredential = useSettings(s => s.rememberConnectorCredential)
  const generation = useRef(0)
  useEffect(() => () => { generation.current++ }, [scope])
  return async (change: ResourcePreferenceChange) => {
    const current = generation.current
    const setup = useConnectorSetup.getState().request
    if (change.kind === 'connector_credential') await rememberCredential(change.connectorId, change.credentialId)
    if (current !== generation.current || (setup && useConnectorSetup.getState().request !== setup)) return
    onChange(change)
  }
}
