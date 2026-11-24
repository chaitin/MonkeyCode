/**
 * [INPUT]: 依赖可信设备目录、控制端账号请求、共享身份与别名校验、工作台协调器及页面目标绑定。
 * [OUTPUT]: 提供设备选择、别名写入、远程设备移除、应用设置及原生接口白名单；远程页面可打开账号知识库窗口和上报读取诊断。
 * [POS]: 设备选择的主进程边界；renderer 只提交设备标识，不能自报端点或权限。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
import type { WebContents } from 'electron'
import { ErrorCode, isDeviceAlias, parseDeviceIdentity, type DeviceIdentity, type DeviceTarget } from '@monkeyai/protocol'
import { MONKEYAI_METHODS as M } from '@monkeyai/protocol/methods'
import { flag, handle, none, setTargetAccessCheck, text, trustedWindow } from './ipc'
import { accountRuntimeRequest, runtimeDevices, runtimeReasonError, runtimeTarget, setDeviceScopeChangedListener } from './runtime'

const remoteHostChannels = new Set([
  'runtime:endpoint', 'devices:target', 'devices:list', 'devices:open', 'devices:local', 'devices:close',
  'settings:open', 'settings:closed', 'knowledge:open', 'account:request', 'feedback:capture',
  'app:info', 'auth:status', 'auth:branding', 'accounts:list',
  'prefs:get', 'prefs:set', 'edit:command', 'edit:copyImage', 'fonts:list', 'hotkeys:set',
  'shell:openExternal', 'update:status', 'update:history',
  'update:check', 'update:download', 'update:skip', 'update:remind', 'update:auto-download', 'update:install',
  'images:fetch', 'images:save',
  'diagnostics:native-viewport', 'diagnostics:session-read',
  'session-notification:show', 'session-notification:dismiss',
  'dialog:pickFiles', 'attachments:resolve', 'attachments:paste', 'attachments:preview',
  'uploads:stageBegin', 'uploads:stageAppend', 'uploads:stageFinish', 'uploads:prepare', 'uploads:send', 'uploads:release', 'uploads:cancel', 'uploads:forget',
  'files:save-bytes', 'files:preview', 'files:choose-save', 'files:save', 'files:cancel',
  'files:media', 'files:release-media',
  'files:link-reply',
  'workspace:html-preview:create', 'workspace:html-preview:show', 'workspace:html-preview:hide',
  'workspace:html-preview:capture', 'workspace:html-preview:revoke',
  'workspace:office-preview:create', 'workspace:office-preview:show', 'workspace:office-preview:hide',
  'workspace:office-preview:capture', 'workspace:office-preview:revoke',
])

export function setupDeviceDirectory(options: {
  open(target: DeviceTarget, newWindow: boolean): void
  has(target: DeviceTarget): boolean
  local(): void
  close(sender: WebContents): void
  openSettings(sender: WebContents, section: string): void
  closeSettings(sender: WebContents): void
  clear(): void
}): void {
  let selection = 0
  setTargetAccessCheck((channel, event) => {
    const target = runtimeTarget(event.sender)
    if (target?.transport === 'relay' && !remoteHostChannels.has(channel)) throw new Error(ErrorCode.remoteHostUnsupported)
  })
  setDeviceScopeChangedListener(() => { selection++; options.clear() })
  handle('devices:target', none, event => runtimeTarget(event.sender))
  // 列表失败时把原因码交给界面，没权限和没功能要说清楚
  handle('devices:list', none, event => runtimeDevices(event.sender).catch(error => { throw runtimeReasonError(error) }))
  handle('devices:rename', args => {
    const target = parseDeviceIdentity(args[0])
    if (!isDeviceAlias(args[1])) throw new Error(ErrorCode.invalidDeviceAlias)
    return [target, args[1]] as [DeviceIdentity, string]
  }, async (event, target, alias) => {
    await accountRuntimeRequest(event.sender, M.devicesRename.name, { ...target, alias }).catch(error => { throw runtimeReasonError(error) })
  })
  handle('devices:local', none, () => { selection++; options.local() })
  handle('devices:remove', args => [parseDeviceIdentity(args[0])] as [DeviceIdentity], async (event, target) => {
    await accountRuntimeRequest(event.sender, M.devicesRemove.name, target).catch(error => { throw runtimeReasonError(error) })
  })
  handle('devices:close', none, event => { selection++; options.close(event.sender) })
  handle('settings:open', args => [text(args[0], ErrorCode.invalidRequest, 32)] as [string], (event, section) => { selection++; options.openSettings(event.sender, section) })
  handle('settings:closed', none, event => options.closeSettings(event.sender))
  handle('devices:open', args => [text(args[0], ErrorCode.invalidDeviceTarget, 36), args[1] === undefined ? false : flag(args[1], ErrorCode.invalidDeviceTarget)] as [string, boolean], async (event, machineId, newWindow) => {
    const current = ++selection
    const directory = await runtimeDevices(event.sender)
    trustedWindow(event)
    if (current !== selection) return
    if (!directory.supported) throw new Error(ErrorCode.remoteAccessUnsupported)
    const device = directory.devices.find(value => value.target.machineId === machineId.toLowerCase())
    if (!device) throw new Error(ErrorCode.invalidDeviceTarget)
    if (device.target.transport === 'local') { options.local(); return }
    if ((!device.executionSupported || !device.compatible || device.accessState !== 'enabled' || device.status !== 'online') && !options.has(device.target)) throw new Error(ErrorCode.deviceOffline)
    options.open(device.target, newWindow)
  })
}
