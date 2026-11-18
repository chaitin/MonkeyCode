/**
 * [INPUT]: 依赖可信窗口 IPC、本机 runtime 状态、Electron 电源事件与防休眠接口。
 * [OUTPUT]: 提供本机远程访问开关和状态通知。macOS/Windows 接电时为重连待命，暂停、撤销或重试终止后释放防休眠。
 * [POS]: 主进程持有防休眠请求；runtime 状态失效仅释放本机请求，不触发页面查询；拔电、休眠与退出也释放。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
import { app, powerMonitor, powerSaveBlocker } from 'electron'
import type { RemoteServiceStatus } from '@monkeyai/protocol'
import { ErrorCode } from '@monkeyai/protocol'
import { MONKEYAI_METHODS as M } from '@monkeyai/protocol/methods'
import { flag, handle, liveWindows } from './ipc'
import { localRuntimeRequest, runtimeReasonError, runtimeRequest, runtimeStatus, setDeviceRemoteChangedListener } from './runtime'
import { writeLog } from './logging'

export function setupDeviceAccess(): void {
  // ---- 接电待命 ----
  // 电源切换事件仅在这两个平台受支持；未知平台不把“读不到电池”当成接电。
  const powerSupported = process.platform === 'darwin' || process.platform === 'win32'
  let standby = false, suspended = false, quitting = false
  let blockerId: number | undefined
  const syncPower = () => {
    let keepAwake = false
    try {
      keepAwake = powerSupported && standby && !suspended && !quitting && powerMonitor.isOnBatteryPower() === false
    } catch {
      writeLog('warn', 'main', 'remote access power source unavailable')
    }
    try {
      if (keepAwake && blockerId === undefined) {
        blockerId = powerSaveBlocker.start('prevent-app-suspension')
      } else if (!keepAwake && blockerId !== undefined) {
        powerSaveBlocker.stop(blockerId)
        blockerId = undefined
      }
    } catch {
      writeLog('warn', 'main', 'remote access sleep prevention update failed')
    }
  }

  // ---- 本机访问入口 ----
  handle('device:remote:status', args => [args[0] === undefined ? false : flag(args[0], ErrorCode.invalidRequest)] as [boolean], (event, refresh) => localRuntimeRequest<RemoteServiceStatus>(event.sender, M.deviceRemoteStatus.name, { refresh }))
  handle('device:remote:set', args => [flag(args[0], ErrorCode.invalidRequest)] as [boolean], async (event, enabled) => {
    try { return await localRuntimeRequest<RemoteServiceStatus>(event.sender, M.deviceRemoteSet.name, { enabled }) }
    catch (error) { throw runtimeReasonError(error) }
  })
  setDeviceRemoteChangedListener(status => {
    // 旧 runtime 只给出原因码。独立身份绑定即使重试，也不能恢复已被拒绝的发布。
    const denied = ['device_revoked', 'permission_denied', 'device_identity_required', 'device_identity_mismatch'].includes(status?.reason ?? '')
    const stopped = status?.phase === 'error' && status.retrying === false
    standby = status?.device?.enabled === true && status.phase !== 'paused' && !status.restoreRequired && !denied && !stopped
    syncPower()
    // 状态失效只清理主进程；页面重查会自动启动 runtime，可能重启正在停用的旧账号。
    if (status === null) return
    for (const win of liveWindows()) win.webContents.send('device:remote:changed')
  })
  if (powerSupported) {
    powerMonitor.on('on-ac', syncPower)
    powerMonitor.on('on-battery', syncPower)
  }
  app.once('before-quit', () => { quitting = true; syncPower() })

  // ---- 休眠与恢复 ----
  let powerChanges = Promise.resolve()
  const changePower = (state: 'suspend' | 'resume') => {
    suspended = state === 'suspend'
    syncPower()
    powerChanges = powerChanges.catch(() => {}).then(async () => {
      if (runtimeStatus() === 'ready') await runtimeRequest(M.deviceRemotePower.name, { state })
    }).catch(() => {})
  }
  powerMonitor.on('suspend', () => changePower('suspend'))
  powerMonitor.on('resume', () => changePower('resume'))
}
