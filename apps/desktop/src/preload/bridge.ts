/**
 * [INPUT]: 依赖 Electron IPC、注入的文件路径函数、登录浏览器的平台能力、宿主能力与 HostApi 契约。
 * [OUTPUT]: 暴露 window.monkeyai，包含按请求隔离的临时登录链接与取消、读取与 ACP 超时诊断、Linux 分架构发行版本查询、安装下载、设备改名与移除、手机配对、独立 PPTX 另存、本机目录打开、知识库独立窗口、工作台、账号、偏好、浏览器权限、Blob 分块暂存和上传订阅，以及当前浏览器页面的受限外部打开。officePreview.createOriginal 传递账号和原件字节。htmlPreview.createKnowledge 传递账号和 HTML 正文。 知识库脚本授权缺省为 false。
 * [POS]: 隔离渲染进程与主进程；持续批注转交显式草稿请求与回执，所有参数由主进程校验。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
import { contextBridge, ipcRenderer } from 'electron'
import { type AuthStatus, type HostApi, type HostFeatures, type HostPlatform, type LoginRequest, type Prefs, type RemoveAccountOptions, type ServerConfig, type NativeFileLinkRequest } from '@monkeyai/host-bridge'
import { ErrorCode, UPLOAD_FILE_BYTES_MAX, type DeviceTarget } from '@monkeyai/protocol'

function subscribe<T>(channel: string, listener: (value: T) => void): () => void {
  const handler = (_event: Electron.IpcRendererEvent, value: T) => listener(value)
  ipcRenderer.on(channel, handler)
  return () => ipcRenderer.removeListener(channel, handler)
}

/** 先订阅再提交；请求结束即退订，其他登录的链接不能进入本次回调。 */
async function invokeLogin(channel: 'auth:login' | 'accounts:switch', value: ServerConfig | string, request?: LoginRequest): Promise<AuthStatus> {
  if (!request) return ipcRenderer.invoke(channel, value)
  const { requestId, onAuthorize } = request
  const unsubscribe = subscribe<{ requestId: string; url: string }>('auth:authorize', event => {
    if (event.requestId === requestId) onAuthorize(event.url)
  })
  try {
    return await ipcRenderer.invoke(channel, value, requestId)
  } finally {
    unsubscribe()
  }
}

// preload 实现 @monkeyai/host-bridge 的 HostApi 并挂到 window.monkeyai。
// 只暴露宿主的事；参数在 main 侧校验。
export function exposeHostApi(getPathForFile: (file: File) => string, features?: HostFeatures, loginBrowserPlatform?: 'darwin' | 'win32'): void {
  const host: HostApi = {
    kind: 'electron',
    ...(features ? { features } : {}),
    platform: process.platform as HostPlatform,
    ...(loginBrowserPlatform && {
      chooseLoginBrowser: (url: string, browserId?: string) => ipcRenderer.invoke('auth:chooseLoginBrowser', url, browserId),
    }),
    ...(loginBrowserPlatform === 'darwin' && {
      listLoginBrowsers: (url: string) => ipcRenderer.invoke('auth:listLoginBrowsers', url),
    }),
    getAppInfo: () => ipcRenderer.invoke('app:info'),
    listFonts: () => ipcRenderer.invoke('fonts:list'),
    getDiagnostics: () => ipcRenderer.invoke('diagnostics:get'),
    reportNativeViewport: diagnostic => ipcRenderer.invoke('diagnostics:native-viewport', diagnostic),
    reportSessionRead: diagnostic => ipcRenderer.invoke('diagnostics:session-read', diagnostic),
    reportAcpTimeout: diagnostic => ipcRenderer.invoke('diagnostics:acp-timeout', diagnostic),
    openLogsDirectory: () => ipcRenderer.invoke('diagnostics:openLogs'),
    getPrefs: () => ipcRenderer.invoke('prefs:get'),
    onPrefsChanged: listener => subscribe('prefs:changed', listener),
    setPrefs: (patch: Prefs) => ipcRenderer.invoke('prefs:set', patch),
    getLinuxDesktopEntry: () => ipcRenderer.invoke('linux:desktopEntry:status'),
    createLinuxDesktopEntry: () => ipcRenderer.invoke('linux:desktopEntry:create'),
    getAuthStatus: () => ipcRenderer.invoke('auth:status'),
    getBranding: (server: ServerConfig) => ipcRenderer.invoke('auth:branding', server),
    login: (server, request) => invokeLogin('auth:login', server, request),
    cancelLogin: requestId => ipcRenderer.invoke('auth:cancelLogin', requestId),
    logout: () => ipcRenderer.invoke('auth:logout'),
    listAccounts: () => ipcRenderer.invoke('accounts:list'),
    switchAccount: (id, request) => invokeLogin('accounts:switch', id, request),
    removeAccount: (id: string, options?: RemoveAccountOptions) => ipcRenderer.invoke('accounts:remove', id, options?.deleteData === true),
    openExternal: (url: string) => ipcRenderer.invoke('shell:openExternal', url),
    revealInFolder: (path: string) => ipcRenderer.invoke('shell:revealInFolder', path),
    openDirectory: (path: string) => ipcRenderer.invoke('shell:openDirectory', path),
    openFileInDefaultApp: path => ipcRenderer.invoke('shell:openFileInDefaultApp', path),
    setDesignMediaOrigins: (origins: string[]) => ipcRenderer.invoke('design:media-origins', origins),
    exportSlideDeck: (scope, request) => ipcRenderer.invoke('workspace:export-pptx', scope, request),
    saveSlideDeck: (scope, fileName) => ipcRenderer.invoke('workspace:save-pptx', scope, fileName),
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
      const target = await ipcRenderer.invoke('devices:target') as DeviceTarget | null
      if (target?.transport === 'relay' && files.some(file => file.size > UPLOAD_FILE_BYTES_MAX)) throw new Error(ErrorCode.uploadTooLarge)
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
    saveFile: (data, name) => ipcRenderer.invoke('files:save-bytes', data, name),
    saveWorkspaceVideo: (sessionId, path, id) => ipcRenderer.invoke('files:save-video', sessionId, path, id),
    cancelWorkspaceVideo: id => ipcRenderer.invoke('files:cancel-video', id),
    captureWindow: () => ipcRenderer.invoke('feedback:capture'),
    getRuntimeEndpoint: rejectedToken => ipcRenderer.invoke('runtime:endpoint', rejectedToken),
    files: {
      onLinkRequest: listener => subscribe<NativeFileLinkRequest>('files:link-request', request => {
        void Promise.resolve().then(() => listener(request)).then(
          link => ipcRenderer.invoke('files:link-reply', { id: request.id, link }),
          () => ipcRenderer.invoke('files:link-reply', { id: request.id, error: ErrorCode.fileReadFailed }),
        ).catch(() => {})
      }),
      preview: link => ipcRenderer.invoke('files:preview', link),
      chooseSave: ref => ipcRenderer.invoke('files:choose-save', ref),
      save: (id, link) => ipcRenderer.invoke('files:save', id, link),
      cancel: id => ipcRenderer.invoke('files:cancel', id),
      media: link => ipcRenderer.invoke('files:media', link),
      releaseMedia: url => ipcRenderer.invoke('files:release-media', url),
    },
    uploads: {
      stageBegin: request => ipcRenderer.invoke('uploads:stageBegin', request),
      stageAppend: (uri, offset, bytes) => ipcRenderer.invoke('uploads:stageAppend', uri, offset, bytes),
      stageFinish: uri => ipcRenderer.invoke('uploads:stageFinish', uri),
      prepare: uri => ipcRenderer.invoke('uploads:prepare', uri),
      send: request => ipcRenderer.invoke('uploads:send', request),
      release: sourceId => ipcRenderer.invoke('uploads:release', sourceId),
      cancel: sourceId => ipcRenderer.invoke('uploads:cancel', sourceId),
      forget: uri => ipcRenderer.invoke('uploads:forget', uri),
      onProgress: listener => subscribe('uploads:progress', listener),
    },
    remoteAccess: {
      status: refresh => ipcRenderer.invoke('device:remote:status', refresh),
      setEnabled: enabled => ipcRenderer.invoke('device:remote:set', enabled),
      onChanged: listener => subscribe('device:remote:changed', listener),
    },
    devices: {
      runtimeRelease: arch => ipcRenderer.invoke('devices:runtime-release', arch),
      installation: arch => ipcRenderer.invoke('devices:installation', arch),
      downloadInstaller: release => ipcRenderer.invoke('devices:download-installer', release.version, release.sha256, release.arch),
      list: () => ipcRenderer.invoke('devices:list'),
      rename: (target, alias) => ipcRenderer.invoke('devices:rename', target, alias),
      remove: target => ipcRenderer.invoke('devices:remove', target),
      open: (machineId, options) => ipcRenderer.invoke('devices:open', machineId, options?.newWindow === true),
      local: () => ipcRenderer.invoke('devices:local'),
      close: () => ipcRenderer.invoke('devices:close'),
      target: () => ipcRenderer.invoke('devices:target'),
      onActivated: listener => subscribe('devices:activated', listener),
    },
    applicationSettings: {
      open: section => ipcRenderer.invoke('settings:open', section),
      closed: () => ipcRenderer.invoke('settings:closed'),
      onOpen: listener => subscribe('settings:open', listener),
    },
    knowledgeBases: { open: (scope, id) => ipcRenderer.invoke('knowledge:open', scope, id) },
    pairing: {
      create: () => ipcRenderer.invoke('pairing:create'),
      status: pairingId => ipcRenderer.invoke('pairing:status', pairingId),
      approve: (pairingId, userCode) => ipcRenderer.invoke('pairing:approve', pairingId, userCode),
      cancel: pairingId => ipcRenderer.invoke('pairing:cancel', pairingId),
    },
    accountRequest: (method, params) => ipcRenderer.invoke('account:request', method, params),
    setHotkeys: (combos: string[]) => ipcRenderer.invoke('hotkeys:set', combos),
    onHotkey: listener => subscribe('app:hotkey', listener),
    htmlPreview: {
      createKnowledge: (scope, content, runScripts = false) => ipcRenderer.invoke('knowledge:preview-html', scope, content, runScripts),
      create: (scope, path, content) => ipcRenderer.invoke('workspace:html-preview:create', scope, path, content),
      show: (url, bounds, pageTurns) => ipcRenderer.invoke('workspace:html-preview:show', url, bounds, pageTurns),
      hide: url => ipcRenderer.invoke('workspace:html-preview:hide', url),
      capture: url => ipcRenderer.invoke('workspace:html-preview:capture', url),
      render: (scope, path, content, width, height) => ipcRenderer.invoke('workspace:html-preview:render', scope, path, content, width, height),
      revoke: url => ipcRenderer.invoke('workspace:html-preview:revoke', url),
      onPageTurn: listener => subscribe('workspace:html-preview:turn', listener),
    },
    officePreview: {
      createOriginal: (scope, format, bytes) => ipcRenderer.invoke('knowledge:preview-original', scope, format, bytes),
      create: (scope, path, remoteLink) => ipcRenderer.invoke('workspace:office-preview:create', scope, path, remoteLink),
      show: (url, bounds) => ipcRenderer.invoke('workspace:office-preview:show', url, bounds),
      hide: url => ipcRenderer.invoke('workspace:office-preview:hide', url),
      capture: url => ipcRenderer.invoke('workspace:office-preview:capture', url),
      revoke: url => ipcRenderer.invoke('workspace:office-preview:revoke', url),
    },
    browser: {
      restore: scope => ipcRenderer.invoke('workspace:browser:restore', scope),
      show: (sessionId, bounds, pageTurnUrl) => ipcRenderer.invoke('workspace:browser:show', sessionId, bounds, pageTurnUrl),
      hide: sessionId => ipcRenderer.invoke('workspace:browser:hide', sessionId),
      close: sessionId => ipcRenderer.invoke('workspace:browser:close', sessionId),
      focusHost: () => ipcRenderer.sendSync('workspace:browser:focus-host'),
      capture: sessionId => ipcRenderer.invoke('workspace:browser:capture', sessionId),
      annotate: (scope, command) => ipcRenderer.invoke('workspace:browser:annotate', scope, command),
      onAnnotationEvent: listener => subscribe('workspace:browser:annotation-event', listener),
      syncAnnotations: (scope, annotations) => ipcRenderer.invoke('workspace:browser:annotation-sync', scope, annotations),
      pickAnnotation: scope => ipcRenderer.invoke('workspace:browser:annotation-pick', scope),
      captureAnnotation: scope => ipcRenderer.invoke('workspace:browser:annotation-capture', scope),
      cancelAnnotation: scope => ipcRenderer.invoke('workspace:browser:annotation-cancel', scope),
      markAnnotations: (scope, annotation) => ipcRenderer.invoke('workspace:browser:annotation-mark', scope, annotation),
      onAnnotationMarker: listener => subscribe('workspace:browser:annotation-marker', listener),
      saveAnnotation: (scope, annotation, image) => ipcRenderer.invoke('workspace:browser:annotation-save', scope, annotation, image),
      navigate: (sessionId, url, navigationId) => ipcRenderer.invoke('workspace:browser:navigate', sessionId, url, navigationId),
      action: (sessionId, action) => ipcRenderer.invoke('workspace:browser:action', sessionId, action),
      openExternal: (scope, url) => ipcRenderer.invoke('workspace:browser:open-external', scope, url),
      reloadDocument: (scope, url, documentId) => ipcRenderer.invoke('workspace:browser:reload-document', scope, url, documentId),
      chromeProfile: () => ipcRenderer.invoke('workspace:browser:chrome-profile'),
      browserFileAction: (scope,url,documentId,kind) => ipcRenderer.invoke('workspace:browser:import-file',scope,url,documentId,kind),
      readProfileHistory: (scope, url, profileId, documentId) => ipcRenderer.invoke('workspace:browser:profile-history', scope, url, profileId, documentId),
      importChromeCookies: (scope, url, profileId, documentId) => ipcRenderer.invoke('workspace:browser:import-chrome-cookies', scope, url, profileId, documentId),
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
      exportExtension: browser => ipcRenderer.invoke('browser-control:export-extension', browser),
      resetSitePermissions: accountId => ipcRenderer.invoke('browser-control:reset-site-permissions', accountId),
      chooseUploadFiles: (scope, tabId) => ipcRenderer.invoke('browser-control:choose-files', scope, tabId),
      pause: (scope, tabId) => ipcRenderer.invoke('browser-control:control', scope, tabId, 'pause'),
      takeOver: (scope, tabId) => ipcRenderer.invoke('browser-control:control', scope, tabId, 'takeOver'),
      resume: (scope, tabId) => ipcRenderer.invoke('browser-control:control', scope, tabId, 'resume'),
      revoke: (scope, tabId) => ipcRenderer.invoke('browser-control:control', scope, tabId, 'revoke'),
      focus: (scope, tabId) => ipcRenderer.invoke('browser-control:control', scope, tabId, 'focus'),
      resolveUnknown: (scope, tabId, operationId, revision) => ipcRenderer.invoke('browser-control:control', scope, tabId, 'resolveUnknown', operationId, revision),
      onState: listener => subscribe('browser-control:state', listener),
    },
    edit: {
      command: command => ipcRenderer.invoke('edit:command', command),
      copyImage: (x, y) => ipcRenderer.invoke('edit:copyImage', x, y),
    },
    dataLocation: {
      get: () => ipcRenderer.invoke('data-location:get'),
      usage: () => ipcRenderer.invoke('data-location:usage'),
      pick: () => ipcRenderer.invoke('data-location:pick'),
      apply: (token, options) => ipcRenderer.invoke('data-location:apply', token, options.deleteSource === true, options.startFresh === true),
    },
  }

  contextBridge.exposeInMainWorld('monkeyai', host)
}
