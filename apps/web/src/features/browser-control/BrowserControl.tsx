import { useEffect, useRef, useState } from 'react'
import { useTranslation } from 'react-i18next'
import type { BrowserHostStatus, BrowserScope, BrowserSessionState, BrowserTab } from '@monkeyai/protocol/browser'
import { Button } from '@monkeyai/ui/components/button'
import { host } from '@/services/host'
import { browserState, enableBrowser, onBrowserState, reviewBrowserActions } from '@/services/browser'
import { newerBrowserState } from '@/services/browser/state'
import { browserBlockingStep, browserSteps, type BrowserStepId } from './steps'
import './browser-control.css'
import { useAuth } from '@/entities/account/store'

const EMPTY: BrowserHostStatus = { available: false, instance: '', stateVersion: 0, connections: [], registered: false, extensionId: '' }

function useBrowserConnection() {
  const accountId = useAuth(state => state.account?.id)
  const [status, setStatus] = useState(EMPTY)
  useEffect(() => {
    setStatus(EMPTY)
    let current = true
    const accept = (next: BrowserHostStatus) => { if (current) setStatus(old => newerBrowserState(old, next) ?? EMPTY) }
    const unsubscribe = host.browserControl.onState(accept)
    void host.browserControl.status().then(accept).catch(() => {})
    return () => { current = false; unsubscribe() }
  }, [accountId])
  return status
}
function useBrowserAction() {
  const { t } = useTranslation()
  const [busy, setBusy] = useState(false), [error, setError] = useState<string | null>(null)
  const mounted = useRef(true)
  useEffect(() => { mounted.current = true; return () => { mounted.current = false } }, [])
  const run = async (action: () => Promise<unknown>) => {
    if (busy) return
    setBusy(true); setError(null)
    try { await action() } catch (error) {
      if (mounted.current) {
        const message = String(error), match = message.match(/\b(?:native_host_unavailable|native_host_registration_changed|browser_extension_missing|tab_in_use|browser_tools_disabled|browser_disconnected|session_not_registered|origin_not_granted|stale_ref|outcome_unknown|browser_mcp_name_conflict|model_vision_unavailable|version_mismatch|unsupported_capability|upload_file_limit|upload_file_changed|upload_not_granted|invalid_browser_url|download_permission_required|upload_cleanup_failed)\b/)
        setError(match ? t('browserControl.errors.' + match[0]) : t('browserControl.failure'))
      }
    } finally { if (mounted.current) setBusy(false) }
  }
  return { busy, error, run }
}

type Action = ReturnType<typeof useBrowserAction>

/** The setup checklist. Identical in settings and in a conversation, so there is
 * only ever one account of where the browser connection stands. */
function BrowserSetup({ status, action }: { status: BrowserHostStatus; action: Action }) {
  const { t } = useTranslation()
  const [copied, setCopied] = useState(false)
  const steps = browserSteps(status)
  const blocking = browserBlockingStep(status)
  const reachable = Object.fromEntries(steps.map(step => [step.id, step.reachable])) as Record<BrowserStepId, boolean>
  const body: Record<BrowserStepId, React.ReactNode> = {
    native: <>
      <p className="browser-control-hint">{t(status.registered ? 'browserControl.steps.nativeDone' : 'browserControl.steps.nativeHint')}</p>
      <div className="browser-control-actions">
        <Button size="sm" variant={status.registered ? 'outline' : 'default'} disabled={action.busy} onClick={() => action.run(() => host.browserControl.registerNativeHost())}>{t(status.registered ? 'browserControl.repair' : 'browserControl.register')}</Button>
        {status.registered && <Button variant="ghost" size="sm" disabled={action.busy} onClick={() => action.run(() => host.browserControl.unregisterNativeHost())}>{t('browserControl.unregister')}</Button>}
      </div>
    </>,
    extension: <>
      <p className="browser-control-hint">{status.connections.length ? t('browserControl.connected', { count: status.connections.length }) : t('browserControl.steps.extensionHint')}</p>
      {!status.connections.length && <>
        {/* "Load unpacked" opens a file picker, and a picker cannot browse into an
            app bundle. Pasting the path is the only route that always works. */}
        <ol className="browser-install-steps">
          <li>{t('browserControl.install.open')}</li>
          <li>{t('browserControl.install.developer')}</li>
          <li>{t('browserControl.install.load')}</li>
          <li>{t('browserControl.install.' + (host.platform === 'win32' ? 'pasteWin' : host.platform === 'linux' ? 'pasteLinux' : 'pasteMac'))}</li>
        </ol>
        {status.extensionPath && <code className="browser-extension-path">{status.extensionPath}</code>}
        <div className="browser-control-actions">
          <Button size="sm" variant={blocking === 'extension' ? 'default' : 'outline'} disabled={action.busy || !reachable.extension} onClick={() => action.run(async () => { await host.browserControl.copyExtensionPath(); setCopied(true) })}>{t(copied ? 'browserControl.pathCopied' : 'browserControl.copyPath')}</Button>
          <Button size="sm" variant="outline" disabled={action.busy || !reachable.extension} onClick={() => action.run(() => host.browserControl.openExtension())}>{t('browserControl.openExtension')}</Button>
        </div>
      </>}
      {status.connections.map(connection => <div key={connection.id}>
        <div className="browser-connection"><strong>{connection.browser}</strong><span>{connection.version}</span></div>
        {!connection.tools.includes('browser_frames') && <p className="browser-control-hint">{t('browserControl.limitedFeatures')}</p>}
      </div>)}
    </>,
  }
  return <ol className="browser-steps">
    {steps.map((step, index) => <li key={step.id} className="browser-step" data-state={step.done ? 'done' : !step.reachable ? 'pending' : step.blocking ? 'current' : 'open'}>
      <span className="browser-step-index" aria-hidden>{step.done ? '✓' : index + 1}</span>
      <div className="browser-step-body">
        <strong>{t('browserControl.steps.' + step.id)}</strong>
        {body[step.id]}
      </div>
    </li>)}
  </ol>
}

export function BrowserConnectionSettings() {
  const { t } = useTranslation(), status = useBrowserConnection(), action = useBrowserAction()
  if (host.kind !== 'electron') return <p className="text-sm text-muted-foreground">{t('browserControl.desktopOnly')}</p>
  return <div className="browser-control-settings">
    <p>{t('browserControl.setupHint')}</p>
    <BrowserSetup status={status} action={action} />
    {status.reason && <p className="browser-control-hint">{t('browserControl.errors.' + status.reason, { defaultValue: t('browserControl.failure') })}</p>}
    {action.error && <p className="browser-control-error" role="alert">{action.error}</p>}
  </div>
}

export function BrowserControlPanel({ scope, active }: { scope: BrowserScope; active: boolean }) {
  const { t } = useTranslation(), connection = useBrowserConnection(), action = useBrowserAction()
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
    const unsubscribe = onBrowserState(next => { if (version.current === current && next.sessionId === scope.sessionId) setState(old => newerBrowserState(old, next, connection.instance)) })
    void refresh().catch(() => {})
    return () => { version.current++; unsubscribe() }
  }, [scope.accountId, scope.sessionId, active, connection.instance])
  if (!active) return null
  const change = (operation: () => Promise<unknown>) => action.run(async () => { await operation(); await refresh() })
  const control = (tab: BrowserTab, command: 'pause' | 'takeOver' | 'resume' | 'revoke' | 'focus') => change(() => host.browserControl[command](scope, tab.id))
  const blocking = browserBlockingStep(connection)
  return <section className="browser-control-panel" aria-label={t('browserControl.title')}>
    <div className="browser-control-heading"><div><h3>{t('browserControl.title')}</h3><p>{t('browserControl.hint')}</p></div><Button variant="ghost" size="sm" disabled={action.busy} onClick={() => action.run(refresh)}>{t('browserControl.refresh')}</Button></div>
    {host.kind !== 'electron' ? <p>{t('browserControl.desktopOnly')}</p> : <>
      {blocking ? <BrowserSetup status={connection} action={action} /> : <>
        <p className="browser-connection-status" role="status"><span className="browser-status-dot online" />{t('browserControl.connected', { count: connection.connections.length })}</p>
        {state?.reason && state.reason !== 'session_not_registered' && <p className="browser-control-error" role="alert">{t('browserControl.errors.' + state.reason, { defaultValue: t('browserControl.failure') })}</p>}
        {!state?.enabled
          ? (!state?.available
            ? <p className="browser-control-hint">{t('browserControl.pending')}</p>
            : <div className="browser-step-body">
              <Button disabled={action.busy} onClick={() => change(() => enableBrowser(scope.sessionId, true))}>{t('browserControl.enable')}</Button>
              <p className="browser-control-hint">{t('browserControl.enableHint')}</p>
            </div>)
          : <div className="browser-control-actions">
            <Button variant="outline" size="sm" disabled={action.busy || state.mode === 'default'} onClick={() => change(() => reviewBrowserActions(scope.sessionId))} title={t('browserControl.approveHint')}>{t(state.mode === 'default' ? 'browserControl.reviewEnabled' : 'browserControl.approveEach')}</Button>
            <Button variant="ghost" size="sm" disabled={action.busy} onClick={() => change(() => enableBrowser(scope.sessionId, false))}>{t('browserControl.disable')}</Button>
          </div>}
      </>}

      <div className="browser-shared-pages"><h4>{t('browserControl.tabs')}</h4>
        {!state?.tabs.length && <div className="browser-control-empty"><p>{t('browserControl.none')}</p><p>{t('browserControl.idle')}</p></div>}
        {state?.tabs.map(tab => <div className="browser-page-card" key={tab.id} data-state={tab.state}>
          <div className="browser-page-title"><strong>{tab.title || tab.url}</strong><span className="browser-page-state">{t('browserControl.state.' + tab.state)}</span></div><p className="browser-page-url">{tab.url}</p>
          {tab.dialog && <div className="browser-outcome"><strong>{t('browserControl.dialog')}</strong><p>{tab.dialog.message}</p><span className="browser-control-hint">{t('browserControl.dialogHint')}</span></div>}
          {tab.state === 'outcome_unknown' && <div className="browser-outcome"><p>{t('browserControl.unknown')}</p><Button variant="outline" size="sm" disabled={action.busy} onClick={() => change(() => host.browserControl.resolveUnknown(scope, tab.id, tab.unknownOperationId!, tab.revision))}>{t('browserControl.verify')}</Button></div>}
          {!!tab.uploads?.length && <ul className="browser-control-hint">{tab.uploads.map(file => <li key={file.id}>{file.name} · {Math.ceil(file.size / 1024)} KB</li>)}</ul>}
          {!!tab.downloads?.length && <><ul className="browser-control-hint">{tab.downloads.map(file => <li key={file.id}>{file.name || t('browserControl.download')} · {t('browserControl.downloadState.' + file.state)}{file.dangerous ? ' · ' + t('browserControl.downloadWarning') : ''}{file.error === 'download_origin_not_granted' ? ' · ' + t('browserControl.errors.download_origin_not_granted') : ''}</li>)}</ul><p className="browser-control-hint">{t('browserControl.downloadLifecycle')}</p></>}
          <div className="browser-control-actions"><Button variant="outline" size="sm" disabled={action.busy || ['revoked', 'needs_rebind'].includes(tab.state)} onClick={() => control(tab, 'focus')}>{t('browserControl.focus')}</Button>
            {tab.tools?.includes('browser_upload') && !['revoked', 'needs_rebind'].includes(tab.state) && <Button variant="outline" size="sm" disabled={action.busy} onClick={() => change(() => host.browserControl.chooseUploadFiles(scope, tab.id))} title={t('browserControl.uploadHint')}>{t('browserControl.chooseFiles')}</Button>}
            {['ready', 'running'].includes(tab.state) && <><Button variant="outline" size="sm" disabled={action.busy} onClick={() => control(tab, 'pause')}>{t('browserControl.pause')}</Button><Button variant="outline" size="sm" disabled={action.busy} onClick={() => control(tab, 'takeOver')}>{t('browserControl.takeOver')}</Button></>}
            {['paused', 'user_control'].includes(tab.state) && <Button size="sm" disabled={action.busy} onClick={() => control(tab, 'resume')}>{t('browserControl.resume')}</Button>}
            {tab.state !== 'revoked' && <Button variant="ghost" size="sm" disabled={action.busy} onClick={() => control(tab, 'revoke')}>{t('browserControl.revoke')}</Button>}
          </div>
        </div>)}
      </div>
    </>}
    {connection.reason && <p className="browser-control-hint">{t('browserControl.errors.' + connection.reason, { defaultValue: t('browserControl.failure') })}</p>}
    {action.error && <p className="browser-control-error" role="alert">{action.error}</p>}
  </section>
}
