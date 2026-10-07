import { contextBridge, ipcRenderer, webUtils } from 'electron'
import { ACP_CLOSED_MESSAGE, ACP_PORT_MESSAGE, type HostApi, type HostPlatform, type Prefs, type RemoveAccountOptions, type ServerConfig } from '@monkeyai/host-bridge'

function subscribe<T>(channel: string, listener: (value: T) => void): () => void {
  const handler = (_event: Electron.IpcRendererEvent, value: T) => listener(value)
  ipcRenderer.on(channel, handler)
  return () => ipcRenderer.removeListener(channel, handler)
}

// preload 实现 @monkeyai/host-bridge 的 HostApi 并挂到 window.monkeyai。
// 只暴露宿主的事；参数在 main 侧校验。
const host: HostApi = {
  kind: 'electron',
  platform: process.platform as HostPlatform,
  getAppInfo: () => ipcRenderer.invoke('app:info'),
  listFonts: () => ipcRenderer.invoke('fonts:list'),
  getDiagnostics: () => ipcRenderer.invoke('diagnostics:get'),
  openLogsDirectory: () => ipcRenderer.invoke('diagnostics:openLogs'),
  getPrefs: () => ipcRenderer.invoke('prefs:get'),
  setPrefs: (patch: Prefs) => ipcRenderer.invoke('prefs:set', patch),
  getAuthStatus: () => ipcRenderer.invoke('auth:status'),
  login: (server: ServerConfig) => ipcRenderer.invoke('auth:login', server),
  cancelLogin: () => ipcRenderer.invoke('auth:cancelLogin'),
  logout: () => ipcRenderer.invoke('auth:logout'),
  listAccounts: () => ipcRenderer.invoke('accounts:list'),
  switchAccount: (id: string) => ipcRenderer.invoke('accounts:switch', id),
  removeAccount: (id: string, options?: RemoveAccountOptions) => ipcRenderer.invoke('accounts:remove', id, options?.deleteData === true),
  openExternal: (url: string) => ipcRenderer.invoke('shell:openExternal', url),
  revealInFolder: (path: string) => ipcRenderer.invoke('shell:revealInFolder', path),
  checkForUpdates: () => ipcRenderer.invoke('update:check'),
  getUpdateStatus: () => ipcRenderer.invoke('update:status'),
  getReleaseHistory: () => ipcRenderer.invoke('update:history'),
  onUpdateStatus: listener => subscribe('update:state', listener),
  showSessionNotification: notification => ipcRenderer.invoke('session-notification:show', notification),
  dismissSessionNotification: target => ipcRenderer.invoke('session-notification:dismiss', target),
  onSessionNotificationClick: listener => subscribe('session-notification:click', listener),
  downloadUpdate: version => ipcRenderer.invoke('update:download', version),
  skipUpdate: version => ipcRenderer.invoke('update:skip', version),
  remindUpdateLater: version => ipcRenderer.invoke('update:remind', version),
  setUpdateAutoDownload: enabled => ipcRenderer.invoke('update:auto-download', enabled),
  installUpdate: () => ipcRenderer.invoke('update:install'),
  pickFolder: () => ipcRenderer.invoke('dialog:pickFolder'),
  pickFolders: () => ipcRenderer.invoke('dialog:pickFolders'),
  pickFiles: () => ipcRenderer.invoke('dialog:pickFiles'),
  resolveDroppedFiles: async (files) => {
    const paths = files.map((file) => {
      const path = webUtils.getPathForFile(file)
      if (!path) throw new Error('attachment_not_local: ' + file.name)
      return path
    })
    return ipcRenderer.invoke('attachments:resolve', [...new Set(paths)])
  },
  resolvePastedFiles: async (files) => {
    const sources = await Promise.all(files.map(async (file) => {
      const path = webUtils.getPathForFile(file)
      // Finder / Explorer 复制的文件直接引用路径；截图没有路径，才读取字节。
      return path ? { path } : { name: file.name, data: new Uint8Array(await file.arrayBuffer()) }
    }))
    return ipcRenderer.invoke('attachments:paste', sources)
  },
  previewAttachment: (uri) => ipcRenderer.invoke('attachments:preview', uri),
  fetchRemoteImage: (url) => ipcRenderer.invoke('images:fetch', url),
  saveImage: (dataUrl, name) => ipcRenderer.invoke('images:save', dataUrl, name),
  captureWindow: () => ipcRenderer.invoke('feedback:capture'),
  getRuntimeEndpoint: () => ipcRenderer.invoke('runtime:endpoint'),
  connectAcp: (requestId) => ipcRenderer.invoke('acp:connect', requestId),
  setHotkeys: (combos: string[]) => ipcRenderer.invoke('hotkeys:set', combos),
  onHotkey: listener => subscribe('app:hotkey', listener),
  htmlPreview: {
    create: (scope, path, content) => ipcRenderer.invoke('workspace:html-preview:create', scope, path, content),
    show: (url, bounds) => ipcRenderer.invoke('workspace:html-preview:show', url, bounds),
    hide: url => ipcRenderer.invoke('workspace:html-preview:hide', url),
    capture: url => ipcRenderer.invoke('workspace:html-preview:capture', url),
    render: (scope, path, content, width, height) => ipcRenderer.invoke('workspace:html-preview:render', scope, path, content, width, height),
    revoke: url => ipcRenderer.invoke('workspace:html-preview:revoke', url),
    publish: (scope, path, content) => ipcRenderer.invoke('workspace:html-preview:publish', scope, path, content),
    onPageTurn: listener => subscribe('workspace:html-preview:turn', listener),
  },
  browser: {
    show: (sessionId, bounds) => ipcRenderer.invoke('workspace:browser:show', sessionId, bounds),
    hide: sessionId => ipcRenderer.invoke('workspace:browser:hide', sessionId),
    close: sessionId => ipcRenderer.invoke('workspace:browser:close', sessionId),
    focusHost: () => ipcRenderer.sendSync('workspace:browser:focus-host'),
    capture: sessionId => ipcRenderer.invoke('workspace:browser:capture', sessionId),
    navigate: (sessionId, url) => ipcRenderer.invoke('workspace:browser:navigate', sessionId, url),
    action: (sessionId, action) => ipcRenderer.invoke('workspace:browser:action', sessionId, action),
    chromeProfile: () => ipcRenderer.invoke('workspace:browser:chrome-profile'),
    importChromeCookies: (scope, url) => ipcRenderer.invoke('workspace:browser:import-chrome-cookies', scope, url),
    onState: listener => subscribe('workspace:browser:state', listener),
    onFocusAddress: listener => subscribe('workspace:browser:focus-address', listener),
    onResearch: listener => subscribe('workspace:browser:research', listener),
  },
  browserControl: {
    status: () => ipcRenderer.invoke('browser-control:status'),
    registerNativeHost: () => ipcRenderer.invoke('browser-control:register'),
    unregisterNativeHost: () => ipcRenderer.invoke('browser-control:unregister'),
    openExtension: () => ipcRenderer.invoke('browser-control:open-extension'),
    copyExtensionPath: () => ipcRenderer.invoke('browser-control:copy-extension-path'),
    chooseUploadFiles: (scope, tabId) => ipcRenderer.invoke('browser-control:choose-files', scope, tabId),
    pause: (scope, tabId) => ipcRenderer.invoke('browser-control:control', scope, tabId, 'pause'),
    takeOver: (scope, tabId) => ipcRenderer.invoke('browser-control:control', scope, tabId, 'takeOver'),
    resume: (scope, tabId) => ipcRenderer.invoke('browser-control:control', scope, tabId, 'resume'),
    revoke: (scope, tabId) => ipcRenderer.invoke('browser-control:control', scope, tabId, 'revoke'),
    focus: (scope, tabId) => ipcRenderer.invoke('browser-control:control', scope, tabId, 'focus'),
    resolveUnknown: (scope, tabId, operationId, revision) => ipcRenderer.invoke('browser-control:control', scope, tabId, 'resolveUnknown', operationId, revision),
    onState: listener => subscribe('browser-control:state', listener),
  },
  terminal: {
    open: (scope, cols, rows, attachmentId) => ipcRenderer.invoke('workspace:terminal:open', scope, cols, rows, attachmentId),
    write: (sessionId, id, data) => ipcRenderer.invoke('workspace:terminal:write', sessionId, id, data),
    resize: (sessionId, id, cols, rows) => ipcRenderer.invoke('workspace:terminal:resize', sessionId, id, cols, rows),
    close: (sessionId, id) => ipcRenderer.invoke('workspace:terminal:close', sessionId, id),
    detach: (scope, id, attachmentId) => ipcRenderer.invoke('workspace:terminal:detach', scope, id, attachmentId),
    acknowledge: (sessionId, id, sequence) => ipcRenderer.invoke('workspace:terminal:acknowledge', sessionId, id, sequence),
    onData: listener => subscribe('workspace:terminal:data', listener),
  },
  edit: {
    command: command => ipcRenderer.invoke('edit:command', command),
    copyImage: (x, y) => ipcRenderer.invoke('edit:copyImage', x, y),
  },
}

contextBridge.exposeInMainWorld('monkeyai', host)

// MessagePort 不能穿过 contextBridge，只能用 window.postMessage 的 transfer 交给页面
ipcRenderer.on('acp:port', (event, requestId: string) => {
  window.postMessage({ type: ACP_PORT_MESSAGE, requestId }, '*', event.ports)
})
ipcRenderer.on('acp:closed', () => {
  window.postMessage({ type: ACP_CLOSED_MESSAGE }, '*')
})
