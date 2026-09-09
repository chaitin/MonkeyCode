import { useEffect, useRef, useState } from 'react'
import { useTranslation } from 'react-i18next'
import { toast } from 'sonner'
import type { MCPTool } from '@monkeyai/protocol'
import { Button } from '@monkeyai/ui/components/button'
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from '@monkeyai/ui/components/dialog'
import { Input } from '@monkeyai/ui/components/input'
import { Label } from '@monkeyai/ui/components/label'
import { Spinner } from '@monkeyai/ui/components/spinner'
import { hostErrorMessage, useAuth } from '@/features/auth/store'
import { useSettings, type ServerConnector } from '@/features/settings/store'
import { host } from '@/services/host'
import { ResourceDialog, useResourceDetail } from '../ResourceEditor'

export function ConnectorAccessDialog({ connector, onClose }: { connector: ServerConnector; onClose: () => void }) {
  const { t } = useTranslation()
  const save = useSettings((s) => s.setConnectorCredential)
  const [headers, setHeaders] = useState([{ key: 'Authorization', value: '' }])
  if (connector.authorization_method === 'oauth') return <ConnectorOAuthDialog connector={connector} onClose={onClose} />
  const names = headers.map((header) => header.key.trim().toLowerCase())
  const valid = headers.length > 0 && headers.every((header) => Boolean(header.key.trim() && header.value.trim())) && new Set(names).size === names.length
  return (
    <ResourceDialog
      title={t('settings.tools.configureAuth', { name: connector.name })}
      description={t('settings.tools.credentialHint')}
      onClose={onClose}
      valid={valid}
      onSave={() => save(connector.id, Object.fromEntries(headers.map((header) => [header.key.trim(), header.value])))}
    >
      <div className="space-y-3">
        {headers.map((header, index) => (
          <div key={index} className="grid grid-cols-[1fr_1.4fr_auto] items-end gap-2">
            <div className="space-y-1">
              <Label htmlFor={`auth-header-${index}`}>{t('settings.tools.headerName')}</Label>
              <Input
                id={`auth-header-${index}`}
                value={header.key}
                onChange={(event) => setHeaders((previous) => previous.map((item, i) => (i === index ? { ...item, key: event.target.value } : item)))}
              />
            </div>
            <div className="space-y-1">
              <Label htmlFor={`auth-value-${index}`}>{t('settings.tools.headerValue')}</Label>
              <Input
                id={`auth-value-${index}`}
                type="password"
                autoComplete="new-password"
                value={header.value}
                onChange={(event) => setHeaders((previous) => previous.map((item, i) => (i === index ? { ...item, value: event.target.value } : item)))}
              />
            </div>
            <Button type="button" size="sm" variant="ghost" onClick={() => setHeaders((previous) => previous.filter((_, i) => i !== index))}>
              {t('settings.common.remove')}
            </Button>
          </div>
        ))}
      </div>
      <Button type="button" variant="outline" size="sm" onClick={() => setHeaders((previous) => [...previous, { key: '', value: '' }])}>
        {t('settings.tools.addHeader')}
      </Button>
    </ResourceDialog>
  )
}
function ConnectorOAuthDialog({ connector, onClose }: { connector: ServerConnector; onClose: () => void }) {
  const { t } = useTranslation()
  const userId = useAuth((s) => s.account?.user.id)
  const callback = useResourceDetail('connector', userId && connector.ownership_type === 'user' && connector.owner_user_id === userId ? connector.id : null)
  const authorize = useSettings((s) => s.authorizeConnector),
    status = useSettings((s) => s.getConnectorAuthorization),
    refresh = useSettings((s) => s.syncNow)
  const [authorizationId, setAuthorizationId] = useState<string | null>(null),
    [busy, setBusy] = useState(false),
    [error, setError] = useState<unknown>(null)
  const active = useRef(true),
    sending = useRef(false),
    close = useRef(onClose)
  useEffect(() => {
    close.current = onClose
  }, [onClose])
  useEffect(() => {
    active.current = true
    return () => {
      active.current = false
    }
  }, [])
  useEffect(() => {
    if (!authorizationId) return
    let live = true,
      timer: ReturnType<typeof setTimeout>
    const poll = async () => {
      try {
        const value = await status(authorizationId)
        if (!live) return
        if (value.status === 'authorized') {
          await refresh()
          if (live) {
            toast.success(t('settings.tools.authorized'))
            close.current()
          }
        } else if (['error', 'expired'].includes(value.status)) {
          setError(new Error(t('settings.tools.authorizationFailed')))
          setAuthorizationId(null)
        } else timer = setTimeout(() => void poll(), 1500)
      } catch (err) {
        if (live) {
          setError(err)
          setAuthorizationId(null)
        }
      }
    }
    timer = setTimeout(() => void poll(), 1000)
    return () => {
      live = false
      clearTimeout(timer)
    }
  }, [authorizationId, status, refresh, t])
  return (
    <Dialog
      open
      onOpenChange={(open) => {
        if (!open) onClose()
      }}
    >
      <DialogContent>
        <DialogHeader>
          <DialogTitle>{t('settings.tools.configureAuth', { name: connector.name })}</DialogTitle>
          <DialogDescription>{t('settings.tools.oauthHint')}</DialogDescription>
        </DialogHeader>
        {callback.detail?.resource.callback_url && (
          <div className="space-y-2">
            <Label htmlFor="connector-callback">{t('settings.tools.callbackUrl')}</Label>
            <Input id="connector-callback" readOnly value={callback.detail.resource.callback_url} className="font-mono text-xs" onFocus={(event) => event.target.select()} />
            <p className="text-xs text-muted-foreground">{t('settings.tools.callbackHint')}</p>
          </div>
        )}
        {authorizationId && (
          <p role="status" className="flex items-center gap-2 text-sm text-muted-foreground">
            <Spinner />
            {t('settings.tools.awaitingAuthorization')}
          </p>
        )}
        {Boolean(error) && (
          <p role="alert" className="break-words text-sm text-destructive">
            {hostErrorMessage(error)}
          </p>
        )}
        <Button
          disabled={busy || Boolean(authorizationId)}
          onClick={() => {
            if (sending.current) return
            sending.current = true
            setBusy(true)
            setError(null)
            void authorize(connector.id)
              .then(async (result) => {
                if (!active.current) return
                await host.openExternal(result.authorization_url)
                if (active.current) setAuthorizationId(result.id)
              })
              .catch((err) => {
                if (active.current) setError(err)
              })
              .finally(() => {
                sending.current = false
                if (active.current) setBusy(false)
              })
          }}
        >
          {busy && <Spinner />}
          {t('settings.tools.authorize')}
        </Button>
      </DialogContent>
    </Dialog>
  )
}
export function ConnectorToolsDialog({ connector, onClose }: { connector: ServerConnector; onClose: () => void }) {
  const { t } = useTranslation()
  const load = useSettings((s) => s.getConnectorTools)
  const [tools, setTools] = useState<MCPTool[] | null>(null),
    [error, setError] = useState<unknown>(null),
    [retry, setRetry] = useState(0)
  useEffect(() => {
    let active = true
    setTools(null)
    setError(null)
    void load(connector.id)
      .then((value) => {
        if (active) setTools(value)
      })
      .catch((err) => {
        if (active) setError(err)
      })
    return () => {
      active = false
    }
  }, [connector.id, load, retry])
  return (
    <Dialog
      open
      onOpenChange={(open) => {
        if (!open) onClose()
      }}
    >
      <DialogContent className="sm:max-w-xl">
        <DialogHeader>
          <DialogTitle>{connector.name}</DialogTitle>
          <DialogDescription>{t('settings.tools.availableTools')}</DialogDescription>
        </DialogHeader>
        {!tools && !error && <Spinner />}
        {Boolean(error) && (
          <div role="alert" className="text-sm text-destructive">
            {hostErrorMessage(error)}
            <Button size="sm" variant="link" onClick={() => setRetry((value) => value + 1)}>
              {t('settings.resources.reload')}
            </Button>
          </div>
        )}
        {tools && (
          <div className="divide-y">
            {tools.length ? (
              tools.map((tool) => (
                <div key={tool.name} className="space-y-1 py-3">
                  <p className="text-sm font-medium">{tool.name}</p>
                  <p className="text-xs leading-relaxed text-muted-foreground">{tool.description}</p>
                </div>
              ))
            ) : (
              <p className="text-sm text-muted-foreground">{t('settings.tools.noTools')}</p>
            )}
          </div>
        )}
      </DialogContent>
    </Dialog>
  )
}
