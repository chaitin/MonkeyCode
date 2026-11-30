/**
 * [INPUT]: 依赖桌面语言匹配、协议类型、工作台激活原因、宿主契约和公开品牌读取函数。
 * [OUTPUT]: 提供 HostApi、可选的知识库原生窗口及本机目录打开接口、LoginRequest 的临时授权链接、取消归属与可选浏览器查询和打开接口、设备改名与移除、手机配对、Linux x64/arm64 发行版本查询、安装选择与下载命令回执、读取与 ACP 超时诊断、共享缩放与背景校验及可选宿主能力；PPTX 原样另存与生成校验分离，新报告可指定窗口语言，校验问题可携带图片能力错误。
 * [POS]: 前端与 Electron preload 的宿主边界；更新状态包含安装复检与调度等待，会话数据另走 ACP 与 HTTP。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
// 宿主能力接口。前端只依赖这个接口；Electron 的 preload 实现它并挂到 window.monkeyai，
// 浏览器版没有宿主，用 createBrowserHost() 的降级实现。
// 这里只放"宿主的事"：应用信息、偏好、服务器配置与登录态、外链、窗口、内嵌浏览器矩形、更新。
// 会话数据走 ACP 与 HTTP；原生浏览器和 PTY 只用账号、会话 ID 关联生命周期与权限。

import type { BrowserHost, HtmlPreviewHost, OfficePreviewHost, WorkspaceScope, NativeViewportDiagnostic } from './workspace'
import type { BrowserControlHost } from './browser-control'
import { readServerBranding, type Branding } from './branding.ts'
import type { HostUploads } from './uploads'
import type { HostFiles } from './files'
import type { AccountRequestMethod, AccountResponse } from './account'
import type { RuntimeInstallArch, RuntimeInstallAvailability, RuntimeInstallOffer, RuntimeInstallDownloadResult } from './runtime-install'
import type { PairingHost } from './pairing'
import type { DesktopLocale } from '@monkeyai/protocol/desktop-locale'
import type { ImageCapabilityFailure } from '@monkeyai/protocol'
export type { RuntimeInstallArch, RuntimeInstallAvailability, RuntimeInstallOffer, RuntimeInstallReason, RuntimeInstallDownloadResult } from './runtime-install'
export type { PairingSession, PairingDevice, PairingPhase, PairingStatus, PairingHost } from './pairing.ts'
export { ACCOUNT_REQUEST_METHODS, isAccountRequestMethod, type AccountRequestMethod, type AccountResponse } from './account.ts'
export type { HostFiles, NativeFileLinkRequest, NativeFileLinkReply } from './files'
export type { HostUploads, UploadPreparedSource, UploadProgress, UploadSendRequest, UploadStageRequest } from './uploads'
export { DEFAULT_BRANDING, defaultBranding, readServerBranding, type Branding } from './branding.ts'
export { readServerClientUpdates, type ServerClientUpdates } from './client-updates.ts'
export type { BrowserControlHost } from './browser-control'
// 值导出带 .ts 扩展名：主进程测试直接在 Node 里加载源码，不带扩展名解析不到（与 @monkeyai/protocol 一致）
export { browserUrl } from './browser-url.ts'
export { DESKTOP_LOCALES, desktopLanguageDirection, isDesktopLocale, resolveDesktopLocale, type DesktopLocale } from '@monkeyai/protocol/desktop-locale'
export { comboKeys, comboMatches, normalizeCombo, strokeCombo } from './hotkeys.ts'
export { UI_SCALES, DEFAULT_UI_SCALE, isUiScale, uiScaleFactor, stepUiScale, type UiScale } from './ui-scale.ts'
export { BACKGROUND_IMAGE_MAX_LENGTH, DEFAULT_BACKGROUND_OPTIONS, isCustomBackground, parseWallpaperRef, wallpaperRef, type CustomBackground, type WallpaperKind } from './theme-background.ts'
export type { KeyStroke } from './hotkeys'
export type { ChromeImportProfile, ChromeProfileOffer, ChromeImportResult, BrowserAnnotationCommand, BrowserAnnotationEvent, BrowserAnnotationCapture, WorkspaceScope, BrowserBounds, BrowserState, BrowserWorkspaceState, BrowserAction, BrowserTarget, BrowserHost, HtmlPreviewHost, OfficePreviewHost } from './workspace'
export type { NativeViewportDiagnostic, NativeViewportSurface, NativeViewportVisibility, NativeViewportObstructionReason } from './workspace'
import { ErrorCode, type EnvironmentScope, type RuntimeEndpoint, type RemoteServiceStatus, type DeviceDirectory, type DeviceIdentity, type DeviceTarget, type DeviceFileRef } from '@monkeyai/protocol'

/** 原生窗口按钮与页面拖动区域共用的高度；WebContentsView 不提供 titlebar-area-height。 */
export const DESKTOP_TITLEBAR_HEIGHT = 36

/** 菜单与主进程共用：仅把本机文档、图片和音视频交给系统，不启动程序或快捷方式。 */
export function canOpenDocumentInDefaultApp(path: string): boolean {
  const normalized = path.replaceAll('\\', '/')
  const local = normalized.replace(/^[a-z]:\//i, '/')
  return local.startsWith('/') && !local.startsWith('//') && !/[:\x00-\x1f]/.test(local)
    && /\.(?:pdf|txt|md|markdown|csv|tsv|docx?|xlsx?|pptx?|odt|ods|odp|rtf|html?|json|png|jpe?g|gif|webp|avif|bmp|tiff?|svg|heic|mp3|m4a|wav|aac|flac|ogg|mp4|mov|webm|mkv)$/i.test(local)
}

export interface SlideDeckExportRequest {
  /** 新报告使用发起窗口语言，旧调用方省略时采用执行设备偏好。 */
  language?: DesktopLocale
  manifestPath: string
  outputPath: string
  fileName: string
  /** 为 false 时只写入工作区，不弹出保存框。下载已有文件时不要重新生成。 */
  saveDialog?: boolean
  /** 优先保存经内容校验的交付文件；过期或缺失时先生成，不能直接信任同名文件。 */
  reuseExisting?: boolean
  /** 用户在客户端明确接受疑似差异的文件摘要；不接受其他版本，也不绕过硬错误或未完成检查。 */
  acceptedWarningDigest?: string
}

export interface SlideDeckValidationIssue {
  slide: number
  severity: 'error' | 'warning'
  code: string
  message: string
  imageFailure?: ImageCapabilityFailure
}

export interface SlideDeckValidation {
  version: 1
  /** 排版质量状态；failed/unavailable 不表示文件生成失败，也不阻止预览。 */
  status: 'passed' | 'warning' | 'failed' | 'unavailable'
  checkedSlides: number
  totalSlides: number
  outputDigest: string
  /** 工作区相对路径；报告写入失败或结果过期时为空，不能因此阻止已有 PPTX 预览。 */
  reportPath: string
  issues: SlideDeckValidationIssue[]
}

export interface SlideDeckExportResult {
  /** 自动检查通过，或用户明确接受疑似视觉差异后才允许保存。 */
  validationAccepted?: boolean
  validation?: SlideDeckValidation
  /** 实际导出输入与输出文件均未变化，复用已生成的可编辑 PPTX。 */
  reused?: boolean
  saved: boolean
  path?: string
  workspacePath: string
  slideCount: number
}

export type HostKind = 'electron' | 'browser'
/**
 * 宿主平台。鸿蒙给的是 'ohos'（Electron 运行时自报的 process.platform），
 * 不是 OpenHarmony 也不是 linux —— 它有自己的权限模型与沙箱，按 linux 处理会走错分支。
 * 页面里的平台分支都是正向判断（'darwin' / 'win32'），其余归到默认分支，
 * 所以新增成员不影响既有行为。
 */
export type HostPlatform = 'darwin' | 'win32' | 'linux' | 'ohos' | 'web'

export interface SessionNotificationScope { accountId: string; serverUrl: string }
export interface SessionNotificationTarget extends SessionNotificationScope { id: string; sessionId: string }
export interface NativeSessionNotification extends SessionNotificationTarget {
  kind: 'success' | 'request' | 'error'
  title: string
  body: string
}

export interface FileAttachment {
  browserAnnotation?: import('@monkeyai/protocol').BrowserAnnotation
  name: string
  uri: string
  size?: number
  /** 已存执行设备的附件；存在时 uri 只作草稿标识，不能交给本机文件接口。 */
  fileRef?: DeviceFileRef
}

/** 发送前的本地附件预览：图片读成 data URL；不是图片、太大或读不到时给出原因 */
export type AttachmentPreview = { kind: 'image'; dataUrl: string } | { kind: 'unavailable'; reason: 'unsupported' | 'too_large' | 'missing' }

/** 反馈用的窗口截图；主进程按反馈的单张上限决定用 PNG 还是 JPEG */
export interface WindowCapture {
  mimeType: 'image/png' | 'image/jpeg'
  data: Uint8Array
}

/** 宿主可提供的产品能力；未声明时保留现代版行为。 */
export interface HostFeatures {
  design: boolean
  browserControl: boolean
  chromeImport: boolean
  officePreview: boolean
}

export interface AppInfo {
  features?: HostFeatures
  name: string
  version: string
  electron: string
  chrome: string
  node: string
  runtime: 'stopped' | 'starting' | 'ready' | 'exited'
  /** 是否打包安装的版本；开发版没有自动更新 */
  packaged: boolean
  /** 设备级数据目录（accounts.json、prefs.json、profiles/ 所在） */
  userDataDir: string
}

/** 设置页诊断分区的信息：应用信息加系统身份与日志位置；浏览器版没有日志文件，路径为空 */
export interface Diagnostics extends AppInfo {
  arch: string
  /** 系统名称，与设备登记上报的 platform 同一套取值（harmonyos / macos / windows / linux） */
  osName: string
  /** 系统版本，与设备登记上报的 os_version 同一套取值 */
  osVersion: string
  /** 主机名；鸿蒙上是设备名（用户在「关于本机」设置的名字，取不到则出厂传播名） */
  hostname: string
  logsDirectory: string
  logFile: string
  logFileSize: number
}

/**
 * Linux Wayland 下窗口图标由合成器按窗口 app_id 查 .desktop 的 Icon= 解析，
 * 而 AppImage 里的那份不会安装到系统；这份状态让界面决定要不要引导用户补一份。
 */
export interface LinuxDesktopEntryStatus {
  /** 当前运行方式（Linux + Wayland + AppImage）需要用户级菜单入口 */
  applicable: boolean
  /** ~/.local/share/applications/monkeyai.desktop 已存在且能读出 Exec */
  installed: boolean
  /** 入口的 Exec 指向当前运行的 AppImage；AppImage 换了新文件名后会变成 false，需要重写 */
  current: boolean
  /** 菜单入口的目标路径 */
  path: string
}

/** 数据目录的来源：默认位置、设置里指定的位置，或 MONKEYAI_USER_DATA（此时不能在设置里更改） */
export type DataLocationSource = 'default' | 'custom' | 'env'

/** 上一次迁移的结果；失败时 code 是 ErrorCode */
export interface DataLocationResult {
  ok: boolean
  code?: string
  from: string
  to: string
  finishedAt: string
  /** 没能按原样重建的链接数（Windows 上缺少创建符号链接的权限时） */
  skippedLinks?: number
}

export interface DataLocationStatus {
  /** 当前数据目录 */
  dir: string
  /** 默认数据目录（位置记录不在任何数据目录里，见 docs/LOCAL-STORAGE.md） */
  defaultDir: string
  source: DataLocationSource
  /** 迁移后待删除的旧数据；没有为 null */
  cleanup: { dir: string; state: 'pending' | 'running' | 'failed'; error?: string } | null
  lastResult: DataLocationResult | null
}

export interface DataLocationUsage { bytes: number; files: number }

/** 主进程校验过的迁移计划；确认时只回传 token，路径不经 renderer 改写 */
export interface DataLocationPlan {
  token: string
  /** 实际的数据目录：所选文件夹下的 MonkeyAI，或直接使用的已有数据目录 */
  target: string
  /** copy：目标是空的，可以把当前数据复制过去，也可以不迁移、在那里重新开始；adopt：目标已是 MonkeyAI 数据目录，直接使用 */
  mode: 'copy' | 'adopt'
  /** 需要复制的字节数；adopt 为 0 */
  bytes: number
  /** 目标所在磁盘的剩余空间；读不到为 null */
  freeBytes: number | null
  /** 目标磁盘放得下现有数据（含余量）；放不下时只能在新位置重新开始。adopt 恒为 true */
  copyFits: boolean
}

export interface DataLocationApplyOptions {
  /** 迁移完成后删除原位置的数据；只在迁移现有数据时生效 */
  deleteSource: boolean
  /** 不迁移现有数据，在新位置从一份新数据开始（需要重新登录）；只对 copy 计划有效，原位置的数据原样保留 */
  startFresh: boolean
}

export interface DataLocationHost {
  get(): Promise<DataLocationStatus>
  /** 统计当前数据目录的大小（跳过可再生缓存） */
  usage(): Promise<DataLocationUsage>
  /** 弹出文件夹选择并校验；取消返回 null。迁回系统盘也是选一次位置，选中默认位置时直接迁回默认位置 */
  pick(): Promise<DataLocationPlan | null>
  /** 记下待执行的更改并重启应用 */
  apply(token: string, options: DataLocationApplyOptions): Promise<void>
}

export interface ReleaseNote { version: string; note: string }

export interface UpdateStatus {
  state: 'idle' | 'checking' | 'available' | 'downloading' | 'downloaded' | 'installing' | 'none' | 'error' | 'unsupported' | 'unconfigured'
  version?: string
  releaseNotes?: string
  message?: string
  /** 同一主进程内单调递增，避免 IPC 查询回包覆盖较新的推送。 */
  revision?: number
  progress?: { percent: number; transferred: number; total: number; bytesPerSecond: number }
  installOnQuit?: boolean
  /** 主动安装已受理，正在复检或等待宿主调度；界面不得提供取消或稍后安装。 */
  installPending?: boolean
  requiresElevation?: boolean
  autoDownload?: boolean
  canDownload?: boolean
  skipped?: boolean
  remindAt?: number
  /** 需要界面把更新弹窗打开：后台检查发现的新版本，或托盘这类界面之外的入口发起的检查。
   *  界面自己发起的检查不带，避免关闭后被迟到的结果重新弹出。 */
  prompt?: boolean
  promptId?: number
}

/** 偏好是一个 JSON 对象，结构由前端定义；宿主存取并同步原生界面主题。 */
export type Prefs = Record<string, unknown>

/** 连接的团队服务器：官方云或私有化部署 */
export type ServerKind = 'official' | 'private'
export interface ServerConfig {
  kind: ServerKind
  /** 服务根地址，不带尾部斜杠 */
  url: string
}

export interface AuthUser {
  /** 服务端返回的稳定用户 ID；服务器地址变化不改变用户身份 */
  id: string
  name: string
  email?: string
  avatarUrl?: string
}

/**
 * 账号按稳定的用户 ID 识别，服务器地址是可更新的连接信息。每个账号一个独立的数据目录（profile）：
 * 登录凭证、团队配置缓存、会话、技能包、内嵌浏览器 cookie 全部按账号隔离。
 * 设备级的东西（界面偏好、device_id）不隔离。
 */
export interface Account {
  /** 新账号使用 user.id；旧账号保留已有的本地 ID，不因改地址重新生成 */
  id: string
  server: ServerConfig
  user: AuthUser
  lastUsedAt: string
}

/** 本次登录的关联标识与链接回调；取消操作必须携带同一个 requestId。 */
export interface LoginRequest {
  requestId: string
  onAuthorize(url: string): void
}

/** 由系统登记的授权链接处理应用。id 只用于本次选择。 */
export interface LoginBrowser {
  id: string
  name: string
  isDefault: boolean
}

export interface AuthStatus {
  loggedIn: boolean
  /** 当前账号；未登录时为 null */
  account: Account | null
  /** 未登录时用于登录页回填的上一次服务器 */
  lastServer: ServerConfig | null
}

/**
 * 账号加上现算的本机登录态。`loggedIn` 不落盘：它取决于 profile 里还有没有凭证，
 * 退出登录会把凭证删掉但保留账号，这时切回去要重新走一遍浏览器登录。
 */
export interface AccountSummary extends Account {
  loggedIn: boolean
}

export interface AccountList {
  accounts: AccountSummary[]
  currentId: string | null
}

export interface RemoveAccountOptions {
  /**
   * 连这个账号在本机的数据一起删：会话记录、工作区产物、技能包、内嵌浏览器数据，即整个 profile 目录。
   * 默认 false：只摘掉账号、作废凭证，数据留在本机，同一用户重新登录后复用同一个 profile。
   */
  deleteData?: boolean
}

/** 右键菜单里的编辑命令。菜单画在页面里，动作仍交给宿主：原生命令带着撤销栈，粘贴也会走真正的 paste 事件 */
export type EditCommand = 'undo' | 'redo' | 'cut' | 'copy' | 'paste' | 'selectAll'

export interface EditHost {
  /** 在窗口当前焦点元素上执行；浏览器版 reject（那里用系统自带的右键菜单） */
  command(command: EditCommand): Promise<void>
  /** 复制视口坐标（CSS 像素）处的图片 */
  copyImage(x: number, y: number): Promise<void>
}

/** 只记录阶段、标识和计数；正文、凭据及原始错误不进入日志。 */
export interface SessionReadDiagnostic {
  requestId: string
  sessionId?: string
  machineId?: string
  connectionId?: string
  method: '_monkeyai/session/messages' | '_monkeyai/session/tool_output' | '_monkeyai/session/queue' | '_monkeyai/session/state/get'
  event: 'stage' | 'slow' | 'complete' | 'failed'
  stage: 'endpoint' | 'headers' | 'body' | 'parse' | 'validate'
  elapsedMs: number
  stageMs: number
  bytes: number
  status?: number
  reason?: 'timeout' | 'cancelled' | 'target_changed' | 'too_large' | 'http_error' | 'invalid_response' | 'network_error' | 'failed'
}

/** ACP 等待超时的定位字段；不传请求正文、端点或凭据。 */
export interface AcpTimeoutDiagnostic {
  method: string
  sessionId?: string
  transport: 'local' | 'relay'
  timeoutMs: number
  elapsedMs: number
}

export interface HostApi {
  uploads: HostUploads
  files: HostFiles
  readonly kind: HostKind
  readonly platform: HostPlatform
  readonly features?: HostFeatures
  getAppInfo(): Promise<AppInfo>
  /** 获取本机可用的字体家族名称。浏览器版返回空列表。 */
  listFonts(): Promise<string[]>
  /** 应用信息加主进程日志的位置与大小 */
  getDiagnostics(): Promise<Diagnostics>
  /** 桌面宿主接收原生视口状态变化，写入现有日志；旧宿主或浏览器可不提供。 */
  reportNativeViewport?(diagnostic: NativeViewportDiagnostic): Promise<void>
  /** 会话数据通道的分阶段诊断写入 main.log；旧宿主或浏览器可不提供。 */
  reportSessionRead?(diagnostic: SessionReadDiagnostic): Promise<void>
  /** ACP 请求超时写入 main.log；旧宿主或浏览器可不提供。 */
  reportAcpTimeout?(diagnostic: AcpTimeoutDiagnostic): Promise<void>
  /** 在系统文件管理器里打开日志目录；浏览器版 reject */
  openLogsDirectory(): Promise<void>
  getPrefs(): Promise<Prefs>
  onPrefsChanged(listener: (prefs: Prefs) => void): () => void
  /** 浅合并写入，返回合并后的全量 */
  setPrefs(patch: Prefs): Promise<Prefs>
  /** Linux Wayland 的菜单入口状态；其它平台 applicable 为 false */
  getLinuxDesktopEntry(): Promise<LinuxDesktopEntryStatus>
  /** 写入 ~/.local/share/applications/monkeyai.desktop 并安装 hicolor 图标；不适用时 reject。
   *  入口已存在但指向旧的 AppImage 时同样重写（current 为 false 就是这种情况）。 */
  createLinuxDesktopEntry(): Promise<LinuxDesktopEntryStatus>
  getAuthStatus(): Promise<AuthStatus>
  /** 无需登录读取公开品牌；证书校验失败拒绝并携带 certificate_untrusted，其余读取失败返回 null。 */
  getBranding(server: ServerConfig): Promise<Branding | null>
  /**
   * 登录到指定服务器。宿主负责整个流程：在 127.0.0.1 上临时监听回调、用系统浏览器打开授权页、
   * PKCE 换 token、拉用户信息、凭证加密落盘。request.onAuthorize 只接收本次临时授权链接，供手动打开；不含 token。
   * 登录成功即创建或激活对应账号的 profile；链接只保留到本次登录结束。
   * 用户在浏览器里没完成时会一直等，直到 cancelLogin 或超时（5 分钟）。
   */
  login(server: ServerConfig, request?: LoginRequest): Promise<AuthStatus>
  /** 取消指定请求；旧请求和其他页面的请求不影响当前登录。省略标识兼容旧调用方的全局取消。 */
  cancelLogin(requestId?: string): Promise<void>
  /** 退出当前账号：解绑当前指针，凭证作废，本地数据保留 */
  logout(): Promise<AuthStatus>
  listAccounts(): Promise<AccountList>
  /** 切换本机账号；凭据已退出时重新登录，request.onAuthorize 接收本次临时授权链接。 */
  switchAccount(id: string, request?: LoginRequest): Promise<AuthStatus>
  /** 把账号从本机账号列表移除并作废凭证；`deleteData` 为真时连它的全部本地数据一起删，否则数据保留给下次登录 */
  removeAccount(id: string, options?: RemoveAccountOptions): Promise<AccountList>
  /** 支持页面下拉菜单的宿主返回当前授权链接的候选应用。 */
  listLoginBrowsers?(url: string): Promise<LoginBrowser[]>
  /** 通过选定应用打开当前授权链接。使用系统选择器的宿主省略应用标识。 */
  chooseLoginBrowser?(url: string, browserId?: string): Promise<void>
  /** 用系统浏览器打开外部链接 */
  openExternal(url: string): Promise<void>
  /** 在系统文件管理器里定位到这个文件或目录；浏览器版无事发生 */
  revealInFolder(path: string): Promise<void>
  /** 在系统文件管理器中打开目录；旧宿主可省略，不能用于执行文件。 */
  openDirectory?(path: string): Promise<void>
  /** 仅桌面端支持：用系统关联应用打开本机普通文件。 */
  openFileInDefaultApp?(path: string): Promise<void>
  /** 设计资源媒体的可信 origin：宿主据此生成响应头 CSP，其它地址不放行 */
  setDesignMediaOrigins(origins: string[]): Promise<void>
  /** 立即检查更新，返回检查后的状态；开发版返回 unsupported */
  checkForUpdates(): Promise<UpdateStatus>
  /** 当前更新状态 */
  getUpdateStatus(): Promise<UpdateStatus>
  /** 最近一次检查拿到的全部历史更新日志，按版本倒序；还没检查过或不支持更新时为空 */
  getReleaseHistory(): Promise<ReleaseNote[]>
  /** 检查、下载进度和安装就绪状态的实时通知。 */
  onUpdateStatus(listener: (status: UpdateStatus) => void): () => void
  /** Show only while the desktop window is in the background. Browser uses in-app toasts. */
  showSessionNotification(notification: NativeSessionNotification): Promise<boolean>
  dismissSessionNotification(target: SessionNotificationTarget): Promise<void>
  onSessionNotificationClick(listener: (target: SessionNotificationTarget) => void): () => void
  downloadUpdate(version: string): Promise<UpdateStatus>
  skipUpdate(version: string): Promise<UpdateStatus>
  remindUpdateLater(version: string): Promise<UpdateStatus>
  setUpdateAutoDownload(enabled: boolean): Promise<UpdateStatus>
  /** 退出并安装已下载的更新 */
  installUpdate(): Promise<void>
  /** 系统文件夹选择框；取消返回 null */
  pickFolder(): Promise<string | null>
  /** 多选本地文件夹；取消返回空数组。 */
  pickFolders(): Promise<string[]>
  /** 选择作为路径引用的本地文件；取消返回空数组。 */
  pickFiles(): Promise<FileAttachment[]>
  /** 从拖入的原生 File 对象解析本地路径；文件内容不经过 IPC。 */
  resolveDroppedFiles(files: File[]): Promise<FileAttachment[]>
  /** 粘贴本地文件或剪贴板图片；没有本地路径的内容由宿主暂存。 */
  resolvePastedFiles(files: File[]): Promise<FileAttachment[]>
  /** 发送前的图片附件预览：只读图片扩展名的普通文件，有大小上限；浏览器版不支持 */
  previewAttachment(uri: string): Promise<AttachmentPreview>
  /** 抓取远程图片（用户点击的回复图片、服务端给的账号头像）：只接受 http(s)，按 Content-Type 判定，有大小与时间上限；浏览器版不支持 */
  fetchRemoteImage(url: string): Promise<AttachmentPreview>
  /** 抓取当前窗口的画面作为反馈截图，按设备像素；调用方先把自己的弹窗收起。浏览器版 reject */
  captureWindow(): Promise<WindowCapture>
  /** 把查看器里的图片保存到用户选的位置；取消时 saved 为 false。浏览器版触发下载 */
  saveImage(dataUrl: string, name: string): Promise<{ saved: boolean; path?: string }>
  /** 原生保存对话框选择目标，文件写入完成后返回；取消时 saved 为 false。浏览器版不支持。 */
  saveFile(data: Uint8Array, name: string): Promise<{ saved: boolean; path?: string }>
  /** 会话文件由 main 重新签发并流式保存；不接受 renderer 提供 URL 或落盘路径。 */
  saveWorkspaceVideo(sessionId: string, path: string, downloadId: string): Promise<{ saved: boolean }>
  cancelWorkspaceVideo(downloadId: string): Promise<void>
  /** 把已提交的演示文稿导出为可编辑 PPTX。 */
  exportSlideDeck(scope: WorkspaceScope, request: SlideDeckExportRequest): Promise<SlideDeckExportResult>
  /** 将会话工作区已有 presentation.pptx 原样另存到用户选择的位置，不生成或校验排版。 */
  saveSlideDeck(scope: WorkspaceScope, fileName: string): Promise<{ saved: boolean; path?: string }>
  /**
   * 当前设备工作台的运行时地址与短期 token，页面用它经 WebSocket 连 /acp；本机目标由宿主按需启动。
   * 远程建连前或握手失败时，可用 rejectedToken 提交当前票据以核验端点和文件域名。
   * 不能改变页面目标；宿主已更新票据时复用新结果，旧票据的迟到请求不使新票据失效。
   * 拉不起来时 reject 错误码（no_active_account、runtime_failed、runtime_not_ready 等）。浏览器版没有本地运行时，返回 null。
   */
  getRuntimeEndpoint(rejectedToken?: string): Promise<RuntimeEndpoint | null>
  /** 当前账号在这台电脑上的远程访问开关，不含长期凭据。 */
  remoteAccess: {
    status(refresh?: boolean): Promise<RemoteServiceStatus>
    setEnabled(enabled: boolean): Promise<RemoteServiceStatus>
    onChanged(listener: () => void): () => void
  }
  devices: {
    /** 旧宿主可缺省；发行清单或产物不可用时返回 null。 */
    runtimeRelease?(arch: RuntimeInstallArch): Promise<string | null>
    installation(arch?: RuntimeInstallArch): Promise<RuntimeInstallAvailability>
    downloadInstaller(release: Pick<RuntimeInstallOffer, 'version' | 'sha256' | 'arch'>): Promise<RuntimeInstallDownloadResult>
    list(): Promise<DeviceDirectory>
    /** 修改账号内的设备别名；完整身份防止旧表单改写另一个账号的同机记录。 */
    rename(target: DeviceIdentity, alias: string): Promise<void>
    /** 从当前账号的设备列表移除另一台设备，撤销其远程访问。 */
    remove(target: DeviceIdentity): Promise<void>
    open(machineId: string, options?: { newWindow?: boolean }): Promise<void>
    local(): Promise<void>
    close(): Promise<void>
    target(): Promise<DeviceTarget | null>
    onActivated(listener: (reason: 'workbench' | 'settings') => void): () => void
  }
  /** 应用设置使用控制端页面；关闭后返回原设备工作台。 */
  applicationSettings: {
    open(section: string): Promise<void>
    closed(): Promise<void>
    onOpen(listener: (section: string) => void): () => void
  }
  /** 知识库使用独立原生窗口；只接受账号范围与库 ID，重复打开保留原窗口。 */
  knowledgeBases?: { open(scope: EnvironmentScope, id: string): Promise<void> }
  /** 手机扫码配对；只有桌面宿主提供，浏览器版不实现。 */
  pairing?: PairingHost
  /** 仅代理白名单账号业务；会话与执行配置仍使用工作台的 ACP 连接。 */
  accountRequest<T>(method: AccountRequestMethod, params: unknown): Promise<AccountResponse<T>>
  /**
   * 告诉宿主当前生效的全局快捷键（`mod+shift+b` 这种写法）。内嵌浏览器和 HTML 预览是独立的原生视图，
   * 焦点在它们里面时页面收不到键盘事件；宿主按这份清单拦截并经 onHotkey 转发回来。浏览器版无事发生。
   */
  setHotkeys(combos: string[]): Promise<void>
  /** 原生视图里按下的全局快捷键 */
  onHotkey(listener: (combo: string) => void): () => void
  htmlPreview: HtmlPreviewHost
  officePreview: OfficePreviewHost
  browser: BrowserHost
  browserControl: BrowserControlHost
  edit: EditHost
  /** 数据存储位置（docs/DATA-LOCATION-PLAN.md）；浏览器版不支持 */
  dataLocation: DataLocationHost
}

declare global {
  interface Window {
    monkeyai?: HostApi
  }
}

const PREFS_KEY = 'monkeyai.prefs'
const ACCOUNTS_KEY = 'monkeyai.accounts'

const readJson = <T>(key: string, fallback: T): T => {
  try {
    return (JSON.parse(localStorage.getItem(key) ?? 'null') as T | null) ?? fallback
  } catch {
    return fallback
  }
}

// 落盘的是 Account，不带 loggedIn：那是返回给前端时才补的视图字段，存下来会变陈旧
interface AccountsFile {
  accounts: Account[]
  currentId: string | null
  lastServer: ServerConfig | null
}

/** ID 会用于 profile 路径；只接受单个安全路径片段，也兼容旧账号 ID。 */
export function isAccountId(value: unknown): value is string {
  return typeof value === 'string' && /^[a-zA-Z0-9][a-zA-Z0-9_-]{0,127}$/.test(value)
}

export function accountIdFor(userId: string): string {
  if (!isAccountId(userId)) throw new Error(ErrorCode.invalidAccountId)
  return userId
}

/** 地址变更后复用同一用户的已有 profile。多个历史 profile 保留，不自动合并或删除。 */
export function resolveAccountId(accounts: Account[], userId: string, currentId: string | null): string {
  const matches = accounts.filter((account) => account.user.id === userId)
  const existing = matches.find((account) => account.id === currentId) ?? matches[0]
  if (existing) {
    if (!isAccountId(existing.id)) throw new Error(ErrorCode.invalidAccountId)
    return existing.id
  }
  const id = accountIdFor(userId)
  if (accounts.some((account) => account.id === id)) throw new Error(ErrorCode.accountIdConflict)
  return id
}

/** 浏览器里没有宿主时的降级实现：偏好与账号存 localStorage */
export function createBrowserHost(): HostApi {
  const unsupported = async (): Promise<never> => { throw new Error(ErrorCode.workspaceHostUnavailable) }
  const readAccounts = (): AccountsFile => readJson<AccountsFile>(ACCOUNTS_KEY, { accounts: [], currentId: null, lastServer: null })
  const writeAccounts = (f: AccountsFile) => localStorage.setItem(ACCOUNTS_KEY, JSON.stringify(f))
  const statusOf = (f: AccountsFile): AuthStatus => {
    const account = f.accounts.find((a) => a.id === f.currentId) ?? null
    return { loggedIn: account !== null, account, lastServer: account?.server ?? f.lastServer }
  }
  // 浏览器降级实现没有凭证这回事，账号永远可以直接切回去
  const listOf = (f: AccountsFile): AccountList => ({ accounts: f.accounts.map((a) => ({ ...a, loggedIn: true })), currentId: f.currentId })
  return {
    kind: 'browser',
    platform: 'web',
    getAppInfo: async () => ({
      name: 'MonkeyAI',
      version: 'web',
      electron: '-',
      chrome: navigator.userAgent.match(/Chrome\/([\d.]+)/)?.[1] ?? '-',
      node: '-',
      runtime: 'exited',
      packaged: false,
      userDataDir: '',
    }),
    listFonts: async () => [],
    getDiagnostics: async () => ({
      name: 'MonkeyAI',
      version: 'web',
      electron: '-',
      chrome: navigator.userAgent.match(/Chrome\/([\d.]+)/)?.[1] ?? '-',
      node: '-',
      runtime: 'exited',
      packaged: false,
      userDataDir: '',
      arch: '-',
      // 浏览器版只知道 navigator 给的信息：系统名统一记 web，版本取 UA 里的平台串
      osName: 'web',
      osVersion: navigator.userAgent,
      hostname: '',
      logsDirectory: '',
      logFile: '',
      logFileSize: 0,
    }),
    openLogsDirectory: unsupported,
    getPrefs: async () => readJson<Prefs>(PREFS_KEY, {}),
    setPrefs: async (patch) => {
      const next = { ...readJson<Prefs>(PREFS_KEY, {}), ...patch }
      localStorage.setItem(PREFS_KEY, JSON.stringify(next))
      return next
    },
    getLinuxDesktopEntry: async () => ({ applicable: false, installed: true, current: true, path: '' }),
    createLinuxDesktopEntry: unsupported,
    getAuthStatus: async () => statusOf(readAccounts()),
    getBranding: server => readServerBranding(server.url),
    login: async (server) => {
      const user: AuthUser = { id: 'demo', name: 'Demo User' }
      const f = readAccounts()
      const id = resolveAccountId(f.accounts, user.id, f.currentId)
      const account: Account = { id, server, user, lastUsedAt: new Date().toISOString() }
      f.accounts = [account, ...f.accounts.filter((a) => a.id !== id)]
      f.currentId = id
      f.lastServer = server
      writeAccounts(f)
      return statusOf(f)
    },
    cancelLogin: async () => {},
    revealInFolder: async () => {},
    setDesignMediaOrigins: async () => {},
    checkForUpdates: async () => ({ state: 'unsupported' }),
    getUpdateStatus: async () => ({ state: 'unsupported' }),
    getReleaseHistory: async () => [],
    onUpdateStatus: () => () => {},
    showSessionNotification: async () => false,
    dismissSessionNotification: async () => {},
    onSessionNotificationClick: () => () => {},
    downloadUpdate: async () => ({ state: 'unsupported' }),
    skipUpdate: async () => ({ state: 'unsupported' }),
    remindUpdateLater: async () => ({ state: 'unsupported' }),
    setUpdateAutoDownload: async () => ({ state: 'unsupported' }),
    installUpdate: async () => {},
    logout: async () => {
      const f = readAccounts()
      f.currentId = null
      writeAccounts(f)
      return statusOf(f)
    },
    listAccounts: async () => listOf(readAccounts()),
    switchAccount: async (id) => {
      const f = readAccounts()
      const account = f.accounts.find((a) => a.id === id)
      if (!account) throw new Error(ErrorCode.unknownAccount)
      account.lastUsedAt = new Date().toISOString()
      f.currentId = id
      f.lastServer = account.server
      writeAccounts(f)
      return statusOf(f)
    },
    removeAccount: async (id) => {
      const f = readAccounts()
      f.accounts = f.accounts.filter((a) => a.id !== id)
      if (f.currentId === id) f.currentId = null
      writeAccounts(f)
      return listOf(f)
    },
    openExternal: async (url) => {
      window.open(url, '_blank', 'noopener,noreferrer')
    },
    pickFolder: async () => null,
    pickFolders: async () => [],
    pickFiles: async () => [],
    uploads: { prepare: unsupported, send: unsupported, release: unsupported, forget: unsupported },
    files: { preview: unsupported, chooseSave: unsupported, save: unsupported, cancel: unsupported, media: unsupported, releaseMedia: unsupported },
    resolveDroppedFiles: unsupported,
    resolvePastedFiles: unsupported,
    previewAttachment: async () => ({ kind: 'unavailable', reason: 'unsupported' }),
    fetchRemoteImage: async () => ({ kind: 'unavailable', reason: 'unsupported' }),
    captureWindow: unsupported,
    saveImage: async (dataUrl, name) => {
      const anchor = document.createElement('a')
      anchor.href = dataUrl
      anchor.download = name
      anchor.click()
      return { saved: true }
    },
    saveFile: unsupported,
    saveWorkspaceVideo: unsupported,
    cancelWorkspaceVideo: unsupported,
    exportSlideDeck: unsupported,
    saveSlideDeck: unsupported,
    // 浏览器里没有原生视图，键盘事件不会丢，不需要转发
    setHotkeys: async () => {},
    onHotkey: () => () => {},
    htmlPreview: { create: unsupported, show: unsupported, hide: async () => {}, capture: unsupported, render: unsupported, revoke: async () => {} },
    officePreview: { create: unsupported, show: unsupported, hide: async () => {}, capture: unsupported, revoke: async () => {} },
    browser: { restore: unsupported, show: unsupported, hide: async () => {}, close: async () => {}, capture: unsupported, navigate: unsupported, action: unsupported, openExternal: unsupported, onState: () => () => {}, onFocusAddress: () => () => {}, onResearch: () => () => {}, reportBuiltinVisibility: async () => {}, onBuiltinVisibility: () => () => {} },
    browserControl: { status: async () => ({ available: false, instance: '', stateVersion: 0, connections: [], extensionId: '', registered: false, reason: 'host_unavailable' }), registerNativeHost: unsupported, unregisterNativeHost: unsupported, openExtension: unsupported, copyExtensionPath: unsupported, exportExtension: unsupported, resetSitePermissions: unsupported, chooseUploadFiles: unsupported, pause: unsupported, takeOver: unsupported, resume: unsupported, revoke: unsupported, focus: unsupported, resolveUnknown: unsupported, onState: () => () => {} },
    edit: { command: unsupported, copyImage: unsupported },
    dataLocation: { get: unsupported, usage: unsupported, pick: unsupported, apply: unsupported },
    onPrefsChanged: () => () => {},
    getRuntimeEndpoint: async () => null,
    remoteAccess: { status: async () => ({ phase: 'unsupported', supported: false }), setEnabled: unsupported, onChanged: () => () => {} },
    devices: { runtimeRelease: async () => null, installation: async () => ({ available: false, reason: 'download_not_configured' }), downloadInstaller: unsupported, list: async () => ({ supported: false, devices: [] }), rename: unsupported, remove: unsupported, open: unsupported, local: unsupported, close: unsupported, target: async () => null, onActivated: () => () => {} },
    applicationSettings: { open: unsupported, closed: async () => {}, onOpen: () => () => {} },
    accountRequest: unsupported,
  }
}

/** 取当前宿主：有 preload 注入就用它，否则降级 */
export function getHost(): HostApi {
  return window.monkeyai ?? createBrowserHost()
}

export { designMediaCsp } from './design-csp.ts'
