/**
 * [INPUT]: 依赖 Electron 的系统协议注册与启动事件、装配入口提供的窗口唤起函数。
 * [OUTPUT]: 提供 setupAppLinks、desktopReturnURL 与安装版、开发版的固定打开链接。
 * [POS]: 桌面外部链接边界；只接受打开主窗口，不接收凭据或执行页面导航。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
import { app } from 'electron'
import { writeLog } from './logging'

const DESKTOP_SCHEME = 'monkeyai'
const DEVELOPMENT_SCHEME = 'monkeyai-dev'
export const DESKTOP_OPEN_URL = `${DESKTOP_SCHEME}://open`
export const DEVELOPMENT_OPEN_URL = `${DEVELOPMENT_SCHEME}://open`

let schemes = { scheme: DESKTOP_SCHEME, developmentScheme: DEVELOPMENT_SCHEME }

function appScheme(): string {
  return app.isPackaged ? schemes.scheme : schemes.developmentScheme
}

export function setupAppLinks(showWindow: () => void, identity = { scheme: DESKTOP_SCHEME, developmentScheme: DEVELOPMENT_SCHEME }): void {
  schemes = identity
  // macOS 的冷启动链接可能早于 ready；此时由正常启动流程创建窗口。
  app.on('open-url', (event, url) => {
    event.preventDefault()
    const target = `${appScheme()}://open`
    if (url !== target && url !== `${target}/`) return
    if (app.isReady()) showWindow()
  })
  // Linux 开发进程没有独立的 .desktop 文件，不能把开发协议指向安装版。
  if (!app.isPackaged && process.platform === 'linux') return
  const registered = !app.isPackaged && process.platform === 'win32'
    ? app.setAsDefaultProtocolClient(appScheme(), process.execPath, [app.getAppPath()])
    : app.setAsDefaultProtocolClient(appScheme())
  if (!registered) {
    writeLog('warn', 'main', 'could not register the desktop return link')
  }
}

export function desktopReturnURL(): string | undefined {
  if (!app.isPackaged && process.platform === 'linux') return undefined
  const registered = !app.isPackaged && process.platform === 'win32'
    ? app.isDefaultProtocolClient(appScheme(), process.execPath, [app.getAppPath()])
    : app.isDefaultProtocolClient(appScheme())
  return registered ? `${appScheme()}://open` : undefined
}
