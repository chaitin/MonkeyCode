/**
 * [INPUT]: 依赖可信 IPC、当前账号、账号变化通知与原生知识库页面工厂。
 * [OUTPUT]: 注册 knowledge:open，同一账号的同一知识库复用原生窗口，切账号或退出登录销毁旧窗口。
 * [POS]: 知识库窗口生命周期边界；renderer 只能提交账号和资源 ID，不能指定 URL、标题或原生窗口参数。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
import { DEVICE_UUID_PATTERN, ErrorCode } from '@monkeyai/protocol'
import { addAccountChangeListener, currentAccount } from './accounts'
import type { DeviceWorkbench } from './device-workbench'
import { handle, record, rendererAlive, text } from './ipc'

const uuid = new RegExp(DEVICE_UUID_PATTERN)

export function setupKnowledgeWindows(create: (id: string) => DeviceWorkbench): void {
  const windows = new Map<string, DeviceWorkbench>()
  addAccountChangeListener(() => {
    for (const owner of windows.values()) {
      const window = owner.nativeWindow()
      if (!window.isDestroyed()) window.destroy()
    }
    windows.clear()
  })
  handle('knowledge:open', args => {
    const scope = record(args[0], ErrorCode.invalidRequest)
    const id = text(args[1], ErrorCode.invalidRequest, 36)
    if (!uuid.test(id)) throw new Error(ErrorCode.invalidRequest)
    return [text(scope.serverUrl, ErrorCode.invalidRequest), text(scope.userId, ErrorCode.invalidRequest, 128), id.toLowerCase()] as const
  }, (_event, serverUrl, userId, id) => {
    const account = currentAccount()
    if (!account) throw new Error(ErrorCode.noActiveAccount)
    if (account.server.url !== serverUrl || account.user.id !== userId) throw new Error(ErrorCode.deviceTargetChanged)
    const key = JSON.stringify([account.id, serverUrl, userId, id])
    let owner = windows.get(key)
    if (!owner || owner.isDestroyed()) {
      owner = create(id)
      windows.set(key, owner)
      const created = owner
      owner.once('closed', () => { if (windows.get(key) === created) windows.delete(key) })
    } else if (!rendererAlive(owner)) owner.webContents.reload()
    owner.show()
  })
}
