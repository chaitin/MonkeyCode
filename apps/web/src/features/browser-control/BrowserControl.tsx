/**
 * [INPUT]: 依赖账号状态、HostApi、浏览器会话能力和 steps 的连接判断。
 * [OUTPUT]: 提供 BrowserConnectionSettings 与 BrowserControlPanel，展示连接、个别浏览器登记失败的警告、页面控制与网站权限重置。
 * [POS]: 浏览器的用户控制入口；设置经本机宿主调用，会话状态经能力服务订阅。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
import { useEffect, useId, useRef, useState } from 'react'
import { useTranslation } from 'react-i18next'
import { toast } from 'sonner'
import { HugeiconsIcon } from '@hugeicons/react'
import { Globe02Icon } from '@hugeicons/core-free-icons'
import { BROWSER_BUILTIN_CONNECTION_ID, type BrowserHostStatus, type BrowserHostWarning, type BrowserScope, type BrowserSessionState, type BrowserTab } from '@monkeyai/protocol/browser'
import { Button } from '@monkeyai/ui/components/button'
import { Tooltip, TooltipContent, TooltipTrigger } from '@monkeyai/ui/components/tooltip'
import { host } from '@/services/host'
import { browserState, enableBrowser, watchBrowserState } from '@/services/browser'
import { newerBrowserState } from '@/services/browser/state'
import { browserBlockingStep, browserSessionBlockingStep, browserTabBlockingStep } from './steps'
import './browser-control.css'
import { useAuth } from '@/entities/account/store'

const EMPTY: BrowserHostStatus = { available: false, instance: '', stateVersion: 0, connections: [], registered: false, extensionId: '' }
const OHOS_COPY = new Set(['browserControl.hint', 'browserControl.sitePermissionsHint', 'browserControl.troubleshoot.hint', 'browserControl.example', 'browserControl.unregisterHint', 'browserControl.desktopOnly', 'browserControl.errors.host_unavailable', 'browserControl.errors.browser_disconnected'])

/** 鸿蒙没有 Chrome / Edge，只在这些文案上换成海泰浏览器和华为浏览器 */
function browserCopy(key: string): string {
  return host.platform === 'ohos' && OHOS_COPY.has(key) ? key + 'Ohos' : key
}

function useBrowserConnection() {
  const accountId = useAuth(state => state.account?.id)
  const [status, setStatus] = useState(EMPTY)
  const [loading, setLoading] = useState(true)
  const version = useRef(0)
  const refresh = async () => {
    const current = version.current
    const next = await host.browserControl.status()
    if (current === version.current) {
      setStatus(old => newerBrowserState(old, next) ?? EMPTY)
      setLoading(false)
    }
    return next
  }
  useEffect(() => {
    version.current++; setStatus(EMPTY); setLoading(true)
    let current = true, received = false
    const accept = (next: BrowserHostStatus) => {
      if (current) { received = true; setStatus(old => newerBrowserState(old, next) ?? EMPTY); setLoading(false) }
    }
    const unsubscribe = host.browserControl.onState(accept)
    void host.browserControl.status().then(accept).catch(() => {
      if (current && !received) { setStatus({ ...EMPTY, reason: 'connection_check_failed' }); setLoading(false) }
    })
    return () => { current = false; version.current++; unsubscribe() }
  }, [accountId])
  return { status, loading, refresh }
}
function useBrowserAction() {
  const { i18n, t } = useTranslation()
  const [busy, setBusy] = useState(false), [error, setError] = useState<string | null>(null)
  const mounted = useRef(true)
  useEffect(() => { mounted.current = true; return () => { mounted.current = false } }, [])
  const run = async (action: () => Promise<unknown>, feedback?: { success: string; failure: string }) => {
    if (busy) return
    setBusy(true); setError(null)
    try {
      await action()
      if (feedback && mounted.current) toast.success(i18n.t(feedback.success))
    } catch (error) {
      if (mounted.current) {
        const message = String(error), match = message.match(/\b(?:native_host_unavailable|native_host_registration_failed|native_host_registration_changed|browser_extension_missing|extension_directory_not_empty|extension_directory_root|extension_directory_huawei|extension_directory_app_data|extension_directory_unwritable|extension_not_exported|tab_in_use|browser_tools_disabled|browser_disconnected|session_not_registered|origin_not_granted|stale_ref|outcome_unknown|browser_mcp_name_conflict|model_vision_unavailable|version_mismatch|unsupported_capability|upload_file_limit|upload_file_changed|upload_not_granted|invalid_browser_url|download_permission_required|upload_cleanup_failed)\b/)
        const detail = match ? browserCopy('browserControl.errors.' + match[0]) : 'browserControl.failure'
        if (feedback) toast.error(i18n.t(feedback.failure), { description: i18n.t(detail), closeButton: true, duration: 8000 })
        else setError(detail)
      }
    } finally { if (mounted.current) setBusy(false) }
  }
  return { busy, error: error ? t(error) : null, run }
}

type Action = ReturnType<typeof useBrowserAction>

/** A browser that could not be registered; the others still connect, so this is not an error. */
function BrowserWarnings({ warnings }: { warnings?: BrowserHostWarning[] }) {
  const { t } = useTranslation()
  if (!warnings?.length) return null
  return <>{warnings.map(warning => <p className="browser-control-hint" role="status" key={warning.code + warning.browser}>{t('browserControl.warnings.' + warning.code, { browser: warning.browser })}</p>)}</>
}

function BrowserInstallGuide({ status, action }: { status: BrowserHostStatus; action: Action }) {
  const { t } = useTranslation()
  const browserChoiceId = useId()
  const [browser, setBrowser] = useState<'chrome' | 'edge' | 'haitai' | 'huawei'>(host.platform === 'ohos' ? 'haitai' : 'chrome')
  const [copied, setCopied] = useState<'address' | 'path' | null>(null)
  const [exportedPath, setExportedPath] = useState(status.extensionPath ?? '')
  const [remembered, setRemembered] = useState(Boolean(status.extensionPath))
  useEffect(() => {
    if (exportedPath || !status.extensionPath) return
    setExportedPath(status.extensionPath)
    setRemembered(true)
  }, [exportedPath, status.extensionPath])
  useEffect(() => {
    if (!copied) return
    const timer = window.setTimeout(() => setCopied(null), 3000)
    return () => window.clearTimeout(timer)
  }, [copied])
  const ohos = host.platform === 'ohos'
  const huaweiChild = (path: string) => {
    const normalized = path.replace(/\/+$/, '')
    const prefix = '/storage/Users/currentUser/Download/com.huawei.hmos.browser/'
    const name = normalized.startsWith(prefix) ? normalized.slice(prefix.length) : ''
    return name !== '' && !name.includes('/')
  }
  const shownPath = browser === 'huawei' && !huaweiChild(exportedPath) ? '' : exportedPath
  const choices = ohos
    ? [{ value: 'haitai' as const, label: t('browserControl.install.haitai'), address: 'haitai://extensions' }, { value: 'huawei' as const, label: t('browserControl.install.huawei'), address: 'hwbrowser://extensions' }]
    : [{ value: 'chrome' as const, label: 'Google Chrome', address: 'chrome://extensions' }, { value: 'edge' as const, label: 'Microsoft Edge', address: 'edge://extensions' }]
  const selected = choices.find(item => item.value === browser) ?? choices[0]
  return <div className="browser-install-guide">
    <fieldset className="browser-install-browser">
      <legend>{t('browserControl.install.chooseBrowser')}</legend>
      <div className="browser-control-actions">
        {choices.map(item => <label key={item.value}>
          <input type="radio" name={browserChoiceId} value={item.value} checked={browser === item.value} onChange={() => { setBrowser(item.value); setCopied(null) }} />
          {item.label}
        </label>)}
      </div>
    </fieldset>
    <ol className="browser-install-steps">
      {ohos && <li>
        <strong>{t('browserControl.install.chooseFolderTitle')}</strong>
        <p>{t(browser === 'huawei' ? 'browserControl.install.chooseFolderHintHuawei' : 'browserControl.install.chooseFolderHint')}</p>
        <Button size="sm" variant="outline" disabled={action.busy} onClick={() => action.run(async () => { const result = await host.browserControl.exportExtension(browser === 'huawei' ? 'huawei' : 'haitai'); if (result.path) { setExportedPath(result.path); setRemembered(result.remembered); setCopied(null) } })}>{t('browserControl.install.chooseFolderAction')}</Button>
        {shownPath && <>
          <p>{t(remembered ? 'browserControl.install.chooseFolderDone' : 'browserControl.install.chooseFolderNotPublic')}</p>
          <div className="browser-install-address">
            <code className="select-text">{shownPath}</code>
            <Button size="sm" variant="outline" disabled={action.busy} onClick={() => action.run(async () => { await navigator.clipboard.writeText(shownPath); setCopied('path') })}>{t(copied === 'path' ? 'browserControl.pathCopied' : 'browserControl.copyPath')}</Button>
          </div>
        </>}
      </li>}
      <li>
        <strong>{t('browserControl.install.openTitle')}</strong>
        <p>{t('browserControl.install.open', { browser: selected.label })}</p>
        <div className="browser-install-address">
          <code className="select-text">{selected.address}</code>
          <Button size="sm" variant="outline" disabled={action.busy} onClick={() => action.run(async () => { await navigator.clipboard.writeText(selected.address); setCopied('address') })}>{t(copied === 'address' ? 'browserControl.install.addressCopied' : 'browserControl.install.copyAddress')}</Button>
        </div>
      </li>
      <li>
        <strong>{t('browserControl.install.loadTitle')}</strong>
        <p>{t('browserControl.install.developer')}</p>
        <p>{t('browserControl.install.' + (ohos ? 'loadOhos' : browser === 'edge' ? 'loadEdge' : 'loadChrome'))}</p>
      </li>
      {!ohos && <li>
        <strong>{t('browserControl.install.folderTitle')}</strong>
        <Button size="sm" variant="outline" disabled={action.busy} onClick={() => action.run(async () => { await host.browserControl.copyExtensionPath(); setCopied('path') })}>{t(copied === 'path' ? 'browserControl.pathCopied' : 'browserControl.copyPath')}</Button>
        <p>{t('browserControl.install.' + (host.platform === 'win32' ? 'pasteWin' : host.platform === 'linux' ? 'pasteLinux' : 'pasteMac'))}</p>
        <details className="browser-install-path">
          <summary role="button">{t('browserControl.install.showPath')}</summary>
          {status.extensionPath && <code className="browser-extension-path">{status.extensionPath}</code>}
          <Button size="sm" variant="ghost" disabled={action.busy} onClick={() => action.run(() => host.browserControl.openExtension())}>{t('browserControl.openExtension')}</Button>
        </details>
      </li>}
    </ol>
    <p className="browser-control-hint" role="status">{t('browserControl.install.finish')}</p>
  </div>
}

/** Registration happens as part of connecting; only the steps the user must
 * perform in their browser belong in the installation guide. */
function BrowserSetup({ status, action, refresh }: { status: BrowserHostStatus; action: Action; refresh: () => Promise<BrowserHostStatus> }) {
  const { t } = useTranslation()
  const [installing, setInstalling] = useState(false)
  const [checked, setChecked] = useState(false)
  const check = () => action.run(async () => {
    const next = await refresh()
    setChecked(Boolean(browserBlockingStep(next)))
  })
  return <div className="browser-setup">
    <div className="browser-setup-intro">
      <span className="browser-setup-icon" aria-hidden="true"><HugeiconsIcon icon={Globe02Icon} size={24} /></span>
      <div><h4>{t('browserControl.setupTitle')}</h4><p className="browser-control-hint">{t('browserControl.setupHint')}</p></div>
    </div>
    <Button className="browser-setup-start" size="sm" variant={installing ? 'ghost' : 'default'} disabled={action.busy} aria-expanded={installing} onClick={() => action.run(async () => {
      if (installing) { setInstalling(false); return }
      if (!status.registered) { await host.browserControl.registerNativeHost(); await refresh() }
      setInstalling(true)
    })}>{t(installing ? 'browserControl.install.hide' : status.registered ? 'browserControl.install.start' : 'browserControl.register')}</Button>
    {installing && <BrowserInstallGuide status={status} action={action} />}
    {installing && <Button className="browser-setup-start" size="sm" variant="outline" disabled={action.busy} onClick={check}>{t(action.busy ? 'browserControl.checking' : 'browserControl.refresh')}</Button>}
    <details className="browser-connection-help">
      <summary role="button">{t('browserControl.troubleshoot.title')}</summary>
      <p className="browser-control-hint">{t(browserCopy('browserControl.troubleshoot.hint'), { check: t('browserControl.refresh'), repair: t('browserControl.repair') })}</p>
      <div className="browser-control-actions">
        <Button size="sm" variant="outline" disabled={action.busy} onClick={check}>{t('browserControl.refresh')}</Button>
        <Button size="sm" variant="ghost" disabled={action.busy} onClick={() => action.run(async () => { await host.browserControl.registerNativeHost(); await refresh(); setChecked(true) })}>{t('browserControl.repair')}</Button>
      </div>
    </details>
    {checked && <p className="browser-control-hint" role="status">{t('browserControl.troubleshoot.notConnected')}</p>}
  </div>
}

function BrowserConnected({ status, builtin = false }: { status: BrowserHostStatus; builtin?: boolean }) {
  const { t } = useTranslation()
  return <div className="browser-connected">
    <p className="browser-connection-status" role="status"><span className="browser-status-dot online" />{t('browserControl.connected', { browsers: [...new Set([...(builtin ? ['MonkeyAI'] : []), ...status.connections.map(connection => connection.browser)])].join(' / ') })}</p>
    {status.connections.some(connection => !connection.tools.includes('browser_frames')) && <p className="browser-control-hint">{t('browserControl.limitedFeatures')}</p>}
  </div>
}

export function BrowserConnectionSettings() {
  const { t } = useTranslation(), { status, loading, refresh } = useBrowserConnection(), action = useBrowserAction()
  const accountId = useAuth(state => state.account?.id)
  if (host.kind !== 'electron') return <p className="text-sm text-muted-foreground">{t(browserCopy('browserControl.desktopOnly'))}</p>
  return <div className="browser-control-settings">
    <p className="browser-control-hint">{t(browserCopy('browserControl.hint'))}</p>
    {loading ? <p className="browser-control-hint" role="status">{t('browserControl.checking')}</p>
      : browserBlockingStep(status) ? <BrowserSetup status={status} action={action} refresh={refresh} />
        : <><BrowserConnected status={status} /><p className="browser-control-hint">{t('browserControl.connectedHint')}</p></>}
    {!loading && <BrowserWarnings warnings={status.warnings} />}
    {status.registered && <details className="browser-connection-help">
      <summary role="button">{t('browserControl.manage')}</summary>
      <p className="browser-control-hint">{t(browserCopy('browserControl.unregisterHint'))}</p>
      <div className="browser-control-actions">
        <Button variant="outline" size="sm" disabled={action.busy} onClick={() => action.run(async () => { await host.browserControl.registerNativeHost(); await refresh() })}>{t('browserControl.repair')}</Button>
        <Button variant="ghost" size="sm" disabled={action.busy} onClick={() => action.run(async () => { await host.browserControl.unregisterNativeHost(); await refresh() })}>{t('browserControl.unregister')}</Button>
      </div>
    </details>}
    <div className="browser-connection-help">
      <p className="browser-control-hint">{t(browserCopy('browserControl.sitePermissionsHint'))}</p>
      <Button variant="outline" size="sm" disabled={action.busy || !accountId} onClick={() => accountId && action.run(() => host.browserControl.resetSitePermissions(accountId), { success: 'browserControl.sitePermissionsReset', failure: 'browserControl.sitePermissionsResetFailed' })}>{t('browserControl.resetSitePermissions')}</Button>
    </div>
    {status.reason && <p className="browser-control-hint">{t(browserCopy('browserControl.errors.' + status.reason), { defaultValue: t('browserControl.failure') })}</p>}
    {action.error && <p className="browser-control-error" role="alert">{action.error}</p>}
  </div>
}

export function BrowserControlPanel({ scope, active }: { scope: BrowserScope; active: boolean }) {
  const { t } = useTranslation(), { status: connection, loading, refresh: refreshConnection } = useBrowserConnection(), action = useBrowserAction()
  const [state, setState] = useState<BrowserSessionState | null>(null)
  const version = useRef(0)
  const refresh = async () => {
    const current = version.current
    const next = await browserState(scope.sessionId)
    if (version.current === current) setState(old => newerBrowserState(old, next, connection.instance))
  }
  useEffect(() => {
    version.current++; setState(null)
    if (!active || !scope.sessionId || host.kind !== 'electron') return
    const current = version.current
    const unsubscribe = watchBrowserState(scope.sessionId, next => { if (version.current === current && next.sessionId === scope.sessionId) setState(old => newerBrowserState(old, next, connection.instance)) })
    return () => { version.current++; unsubscribe() }
  }, [scope.accountId, scope.sessionId, active, connection.instance])
  if (!active) return null
  const change = (operation: () => Promise<unknown>) => action.run(async () => { await operation(); await refresh() })
  const control = (tab: BrowserTab, command: 'pause' | 'resume' | 'revoke' | 'focus') => action.run(async () => {
    await host.browserControl[command](scope, tab.id)
    // The host has acknowledged the action. A failed follow-up read must not
    // tell the user to repeat an action that already succeeded.
    await refresh().catch(() => {})
  }, { success: `browserControl.feedback.${command}.success`, failure: `browserControl.feedback.${command}.failure` })
  const blocking = browserSessionBlockingStep(connection)
  return <section className="browser-control-panel" aria-label={t('browserControl.title')}>
    <div className="browser-control-heading"><h3>{t('browserControl.panelTitle')}</h3><p>{t(browserCopy('browserControl.hint'))}</p></div>
    {host.kind !== 'electron' ? <p>{t(browserCopy('browserControl.desktopOnly'))}</p> : loading ? <p className="browser-control-hint" role="status">{t('browserControl.checking')}</p> : <>
      {blocking ? <BrowserSetup key={connection.instance} status={connection} action={action} refresh={refreshConnection} /> : <>
        <BrowserConnected status={connection} builtin={connection.builtinAvailable} />
        {state?.reason && state.reason !== 'session_not_registered' && <p className="browser-control-error" role="alert">{t(browserCopy('browserControl.errors.' + state.reason), { defaultValue: t('browserControl.failure') })}</p>}
        {!state?.enabled
          ? (!state?.available
            ? <p className="browser-control-hint">{t('browserControl.pending')}</p>
            : <div className="browser-step-body">
              <Button disabled={action.busy} onClick={() => change(() => enableBrowser(scope.sessionId, true))}>{t('browserControl.enable')}</Button>
              <p className="browser-control-hint">{t('browserControl.enableHint')}</p>
            </div>)
          : null}
      </>}
      {!loading && <BrowserWarnings warnings={connection.warnings} />}

      {((!blocking && state?.enabled) || !!state?.tabs.length) && <div className="browser-shared-pages">
        <div className="browser-pages-heading">
          <h4>{t('browserControl.tabs')}</h4>
          {state?.enabled && <Tooltip>
            <TooltipTrigger render={<Button className="browser-session-toggle" variant="ghost" size="xs" disabled={action.busy} onClick={() => change(() => enableBrowser(scope.sessionId, false))} />}>
              {t('browserControl.disable')}
            </TooltipTrigger>
            <TooltipContent side="bottom" align="end">{t('browserControl.disableHint')}</TooltipContent>
          </Tooltip>}
        </div>
        {!state?.tabs.length && <div className="browser-control-empty"><HugeiconsIcon icon={Globe02Icon} size={24} aria-hidden="true" /><p>{t('browserControl.none')}</p><p>{t('browserControl.idle')}</p><blockquote>{t(browserCopy('browserControl.example'))}</blockquote><p>{t('browserControl.pagesHint')}</p></div>}
        {state?.tabs.map(tab => <div className="browser-page-card" key={tab.id} data-state={tab.state}>
          <div className="browser-page-title"><strong>{tab.title || tab.url}</strong><span className="browser-page-state">{t('browserControl.state.' + tab.state)}</span></div><p className="browser-page-url">{tab.url}</p>
          {tab.state !== 'outcome_unknown' && <p className="browser-control-hint">{t('browserControl.stateHint.' + tab.state)}</p>}
          {tab.dialog && <div className="browser-outcome"><strong>{t('browserControl.dialog')}</strong><p>{tab.dialog.message}</p><span className="browser-control-hint">{t('browserControl.dialogHint')}</span></div>}
          {tab.state === 'outcome_unknown' && <div className="browser-outcome"><p>{t('browserControl.unknown')}</p><Button variant="outline" size="sm" disabled={action.busy || !!browserTabBlockingStep(connection, tab) || !state.enabled} onClick={() => change(() => host.browserControl.resolveUnknown(scope, tab.id, tab.unknownOperationId!, tab.revision))}>{t('browserControl.verify')}</Button></div>}
          {!!tab.uploads?.length && <ul className="browser-control-hint">{tab.uploads.map(file => <li key={file.id}>{file.name} · {Math.ceil(file.size / 1024)} KB</li>)}</ul>}
          {!!tab.downloads?.length && <><ul className="browser-control-hint">{tab.downloads.map(file => <li key={file.id}>{file.name || t('browserControl.download')} · {t('browserControl.downloadState.' + file.state)}{file.dangerous ? ' · ' + t('browserControl.downloadWarning') : ''}{file.error === 'download_origin_not_granted' ? ' · ' + t('browserControl.errors.download_origin_not_granted') : ''}</li>)}</ul><p className="browser-control-hint">{t('browserControl.downloadLifecycle')}</p></>}
          {tab.state !== 'revoked' && <div className="browser-control-actions">
            {tab.state !== 'needs_rebind' && <>
              {tab.connectionId !== BROWSER_BUILTIN_CONNECTION_ID && <Button variant="outline" size="sm" disabled={action.busy || !!browserTabBlockingStep(connection, tab)} onClick={() => control(tab, 'focus')}>{t('browserControl.focus')}</Button>}
              {['ready', 'running'].includes(tab.state) && <Button variant="outline" size="sm" disabled={action.busy} onClick={() => control(tab, 'pause')}>{t('browserControl.pause')}</Button>}
              {['paused', 'user_control'].includes(tab.state) && <Button size="sm" disabled={action.busy || !!browserTabBlockingStep(connection, tab) || !state.enabled} onClick={() => control(tab, 'resume')}>{t('browserControl.resume')}</Button>}
            </>}
            <Tooltip>
              <TooltipTrigger render={<Button variant="outline" size="sm" disabled={action.busy} onClick={() => control(tab, 'revoke')} />}>
                {t('browserControl.revoke')}
              </TooltipTrigger>
              <TooltipContent side="bottom" align="end">{t('browserControl.revokeHint')}</TooltipContent>
            </Tooltip>
          </div>}
        </div>)}
      </div>}
    </>}
    {connection.reason && <p className="browser-control-hint">{t(browserCopy('browserControl.errors.' + connection.reason), { defaultValue: t('browserControl.failure') })}</p>}
    {action.error && <p className="browser-control-error" role="alert">{action.error}</p>}
  </section>
}
