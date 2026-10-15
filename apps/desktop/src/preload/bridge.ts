/**
 * [INPUT]: 依赖 Electron IPC、注入的文件路径读取函数、可选能力范围与 HostApi 契约。
 * [OUTPUT]: 向主页面暴露 window.monkeyai，包括原生文件保存、品牌查询、原生视口诊断与数据存储位置。
 * [POS]: 隔离渲染进程与主进程；请求参数由主进程校验。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
import { contextBridge, ipcRenderer } from 'electron'
import { type HostApi, type HostFeatures, type HostPlatform, type Prefs, type RemoveAccountOptions, type ServerConfig } from '@monkeyai/host-bridge'

function subscribe<T>(channel: string, listener: (value: T) => void): () => void {
  const handler = (_event: Electron.IpcRendererEvent, value: T) => listener(value)
  ipcRenderer.on(channel, handler)
  return () => ipcRenderer.removeListener(channel, handler)
}

// preload 实现 @monkeyai/host-bridge 的 HostApi 并挂到 window.monkeyai。
// 只暴露宿主的事；参数在 main 侧校验。
export function exposeHostApi(getPathForFile: (file: File) => string, features?: HostFeatures): void {
  const host: HostApi = {
    kind: 'electron',
    ...(features ? { features } : {}),
    platform: process.platform as HostPlatform,
    getAppInfo: () => ipcRenderer.invoke('app:info'),
    listFonts: () => ipcRenderer.invoke('fonts:list'),
    getDiagnostics: () => ipcRenderer.invoke('diagnostics:get'),
    reportNativeViewport: diagnostic => ipcRenderer.invoke('diagnostics:native-viewport', diagnostic),
    openLogsDirectory: () => ipcRenderer.invoke('diagnostics:openLogs'),
    getPrefs: () => ipcRenderer.invoke('prefs:get'),
    setPrefs: (patch: Prefs) => ipcRenderer.invoke('prefs:set', patch),
    getLinuxDesktopEntry: () => ipcRenderer.invoke('linux:desktopEntry:status'),
    createLinuxDesktopEntry: () => ipcRenderer.invoke('linux:desktopEntry:create'),
    getAuthStatus: () => ipcRenderer.invoke('auth:status'),
    getBranding: (server: ServerConfig) => ipcRenderer.invoke('auth:branding', server),
    login: (server: ServerConfig) => ipcRenderer.invoke('auth:login', server),
    cancelLogin: () => ipcRenderer.invoke('auth:cancelLogin'),
    logout: () => ipcRenderer.invoke('auth:logout'),
    listAccounts: () => ipcRenderer.invoke('accounts:list'),
    switchAccount: (id: string) => ipcRenderer.invoke('accounts:switch', id),
    removeAccount: (id: string, options?: RemoveAccountOptions) => ipcRenderer.invoke('accounts:remove', id, options?.deleteData === true),
    openExternal: (url: string) => ipcRenderer.invoke('shell:openExternal', url),
    revealInFolder: (path: string) => ipcRenderer.invoke('shell:revealInFolder', path),
    exportSlideDeck: (scope, request) => ipcRenderer.invoke('workspace:export-pptx', scope, request),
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
        const path = getPathForFile(file)
        if (!path) throw new Error('attachment_not_local: ' + file.name)
        return path
      })
      return ipcRenderer.invoke('attachments:resolve', [...new Set(paths)])
    },
    resolvePastedFiles: async (files) => {
      const sources = await Promise.all(files.map(async (file) => {
        const path = getPathForFile(file)
        // Finder / Explorer 复制的文件直接引用路径；截图没有路径，才读取字节。
        return path ? { path } : { name: file.name, data: new Uint8Array(await file.arrayBuffer()) }
      }))
      return ipcRenderer.invoke('attachments:paste', sources)
    },
    previewAttachment: (uri) => ipcRenderer.invoke('attachments:preview', uri),
    fetchRemoteImage: (url) => ipcRenderer.invoke('images:fetch', url),
    saveImage: (dataUrl, name) => ipcRenderer.invoke('images:save', dataUrl, name),
    saveFile: (data, name) => ipcRenderer.invoke('files:save', data, name),
    captureWindow: () => ipcRenderer.invoke('feedback:capture'),
    getRuntimeEndpoint: () => ipcRenderer.invoke('runtime:endpoint'),
    setHotkeys: (combos: string[]) => ipcRenderer.invoke('hotkeys:set', combos),
    onHotkey: listener => subscribe('app:hotkey', listener),
    htmlPreview: {
      create: (scope, path, content) => ipcRenderer.invoke('workspace:html-preview:create', scope, path, content),
      show: (url, bounds, pageTurns) => ipcRenderer.invoke('workspace:html-preview:show', url, bounds, pageTurns),
      hide: url => ipcRenderer.invoke('workspace:html-preview:hide', url),
      capture: url => ipcRenderer.invoke('workspace:html-preview:capture', url),
      render: (scope, path, content, width, height) => ipcRenderer.invoke('workspace:html-preview:render', scope, path, content, width, height),
      revoke: url => ipcRenderer.invoke('workspace:html-preview:revoke', url),
      onPageTurn: listener => subscribe('workspace:html-preview:turn', listener),
    },
    officePreview: {
      create: (scope, path) => ipcRenderer.invoke('workspace:office-preview:create', scope, path),
      show: (url, bounds) => ipcRenderer.invoke('workspace:office-preview:show', url, bounds),
      hide: url => ipcRenderer.invoke('workspace:office-preview:hide', url),
      capture: url => ipcRenderer.invoke('workspace:office-preview:capture', url),
      revoke: url => ipcRenderer.invoke('workspace:office-preview:revoke', url),
    },
    browser: {
      show: (sessionId, bounds, pageTurnUrl) => ipcRenderer.invoke('workspace:browser:show', sessionId, bounds, pageTurnUrl),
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
      reportBuiltinVisibility: (scope, visible) => ipcRenderer.invoke('workspace:browser:visibility-state', scope, visible),
      onBuiltinVisibility: listener => subscribe('workspace:browser:visibility', listener),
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
    dataLocation: {
      get: () => ipcRenderer.invoke('data-location:get'),
      usage: () => ipcRenderer.invoke('data-location:usage'),
      pick: () => ipcRenderer.invoke('data-location:pick'),
      apply: (token, options) => ipcRenderer.invoke('data-location:apply', token, options.deleteSource === true, options.startFresh === true),
    },
    edit: {
      command: command => ipcRenderer.invoke('edit:command', command),
      copyImage: (x, y) => ipcRenderer.invoke('edit:copyImage', x, y),
    },
  }

  contextBridge.exposeInMainWorld('monkeyai', host)
}
