/**
 * [INPUT]: 依赖可信窗口 IPC、本机 runtime 请求和系统休眠事件。
 * [OUTPUT]: 提供本机远程访问状态、开关及状态通知的宿主接缝。
 * [POS]: 设置页只经 main 修改本机发布状态；网络凭据保留在 runtime。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
import { powerMonitor } from 'electron'
import type { RemoteServiceStatus } from '@monkeyai/protocol'
import { ErrorCode } from '@monkeyai/protocol'
import { MONKEYAI_METHODS as M } from '@monkeyai/protocol/methods'
import { flag, handle, liveWindows } from './ipc'
import { localRuntimeRequest, runtimeRequest, runtimeStatus, setDeviceRemoteChangedListener } from './runtime'

export function setupDeviceAccess(): void {
  handle('device:remote:status', args => [args[0] === undefined ? false : flag(args[0], ErrorCode.invalidRequest)] as [boolean], (event, refresh) => localRuntimeRequest<RemoteServiceStatus>(event.sender, M.deviceRemoteStatus.name, { refresh }))
  handle('device:remote:set', args => [flag(args[0], ErrorCode.invalidRequest)] as [boolean], async (event, enabled) => {
    try { return await localRuntimeRequest<RemoteServiceStatus>(event.sender, M.deviceRemoteSet.name, { enabled }) }
    catch (error) {
      const reason = (error as { data?: { reason?: unknown } } | null)?.data?.reason
      if (typeof reason === 'string' && /^[a-z_]{1,80}$/.test(reason)) throw new Error(reason)
      throw error
    }
  })
  setDeviceRemoteChangedListener(() => {
    for (const win of liveWindows()) win.webContents.send('device:remote:changed')
  })
  let powerChanges = Promise.resolve()
  const changePower = (state: 'suspend' | 'resume') => {
    powerChanges = powerChanges.catch(() => {}).then(async () => {
      if (runtimeStatus() === 'ready') await runtimeRequest(M.deviceRemotePower.name, { state })
    }).catch(() => {})
  }
  powerMonitor.on('suspend', () => changePower('suspend'))
  powerMonitor.on('resume', () => changePower('resume'))
}
