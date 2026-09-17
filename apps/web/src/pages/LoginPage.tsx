import { useState } from 'react'
import { useTranslation } from 'react-i18next'
import { useNavigate } from 'react-router'
import type { ServerKind } from '@monkeyai/host-bridge'
import logo from '@monkeyai/ui/assets/logo.png'
import { Button } from '@monkeyai/ui/components/button'
import { Checkbox } from '@monkeyai/ui/components/checkbox'
import { Input } from '@monkeyai/ui/components/input'
import { Label } from '@monkeyai/ui/components/label'
import { ToggleGroup, ToggleGroupItem } from '@monkeyai/ui/components/toggle-group'
import { OFFICIAL_SERVER, OFFICIAL_SERVER_URL, PRIVACY_URL, TERMS_URL, normalizeServerUrl } from '@/features/auth/servers'
import { useAuth } from '@/entities/account/store'
import { host } from '@/services/host'
import { LanguageSwitch } from '@/shared/i18n/LanguageSwitch'
import { ErrorCode, errorCode } from '@monkeyai/protocol'
import { friendlyError } from '@/shared/errors'

export function LoginPage() {
  const { t } = useTranslation()
  const navigate = useNavigate()
  const lastServer = useAuth((s) => s.lastServer)
  const login = useAuth((s) => s.login)
  const cancelLogin = useAuth((s) => s.cancelLogin)

  const [kind, setKind] = useState<ServerKind>(lastServer?.kind ?? 'official')
  const [privateUrl, setPrivateUrl] = useState(lastServer?.kind === 'private' ? lastServer.url : '')
  const [agreed, setAgreed] = useState(false)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)

  const normalizedPrivate = normalizeServerUrl(privateUrl)
  const privateInvalid = kind === 'private' && privateUrl.trim() !== '' && normalizedPrivate === null
  // http 地址下 OAuth 令牌明文传输，只适合内网的私有化部署
  const insecure = kind === 'private' && normalizedPrivate !== null && normalizedPrivate.startsWith('http://')
  const canLogin = agreed && !busy && (kind === 'official' || normalizedPrivate !== null)

  const submit = async () => {
    if (!canLogin) return
    setBusy(true)
    setError(null)
    try {
      await login(kind === 'official' ? OFFICIAL_SERVER : { kind: 'private', url: normalizedPrivate! })
      void navigate('/', { replace: true })
    } catch (err) {
      // 用户自己点的取消和被新登录顶掉都由宿主以 login_cancelled 错误码告知，不算错误
      if (errorCode(err) !== ErrorCode.loginCancelled) setError(friendlyError(err, t) || t('login.failed'))
    } finally {
      setBusy(false)
    }
  }

  const cancel = () => {
    void cancelLogin()
  }

  const legalLink = (url: string, label: string) => (
    <Button
      type="button"
      variant="link"
      size="xs"
      className="h-auto p-0 align-baseline text-inherit underline"
      onClick={(e) => {
        e.preventDefault()
        void host.openExternal(url)
      }}
    >
      {label}
    </Button>
  )

  return (
    <main className="app-viewport relative mt-(--titlebar-height) flex items-center justify-center bg-background text-foreground">
      <LanguageSwitch className="absolute top-4 right-4" />

      {/* noValidate：地址允许不带协议，校验由 normalizeServerUrl 做，不让浏览器的 type=url 规则拦截提交 */}
      <form
        noValidate
        className="flex w-[440px] flex-col gap-6"
        onSubmit={(e) => {
          e.preventDefault()
          void submit()
        }}
      >
        <div className="flex flex-col items-center gap-3 text-center">
          <img src={logo} alt="MonkeyAI" className="size-16" draggable={false} />
          <div>
            <h1 className="text-xl font-semibold">{t('login.title')}</h1>
            <p className="mt-1 text-sm text-muted-foreground">{t('login.subtitle')}</p>
          </div>
        </div>

        <div className="flex flex-col gap-2">
          <Label>{t('login.server')}</Label>
          <ToggleGroup
            variant="outline"
            className="w-full"
            value={[kind]}
            onValueChange={(value) => {
              const next = (value as ServerKind[])[0]
              if (next) setKind(next)
            }}
          >
            <ToggleGroupItem value="official" className="flex-1">
              {t('login.official')}
            </ToggleGroupItem>
            <ToggleGroupItem value="private" className="flex-1">
              {t('login.private')}
            </ToggleGroupItem>
          </ToggleGroup>
          {kind === 'official' ? (
            <p className="text-xs text-muted-foreground">{OFFICIAL_SERVER_URL}</p>
          ) : (
            <div className="flex flex-col gap-1.5">
              <Input
                type="text"
                inputMode="url"
                autoComplete="url"
                placeholder={t('login.privatePlaceholder')}
                value={privateUrl}
                onChange={(e) => setPrivateUrl(e.target.value)}
                aria-invalid={privateInvalid || undefined}
                aria-label={t('login.privateUrl')}
              />
              <p className={insecure ? 'text-xs text-amber-600 dark:text-amber-400' : 'text-xs text-muted-foreground'}>
                {privateInvalid ? t('login.invalidUrl') : insecure ? t('login.insecureHint') : t('login.privateHint')}
              </p>
            </div>
          )}
        </div>

        <label className="flex cursor-pointer items-center gap-2 text-xs text-muted-foreground select-none">
          <Checkbox checked={agreed} onCheckedChange={(checked) => setAgreed(checked === true)} />
          <span className="whitespace-nowrap">
            {t('login.agreePrefix')}
            {legalLink(TERMS_URL, t('login.terms'))}
            {t('login.and')}
            {legalLink(PRIVACY_URL, t('login.privacy'))}
          </span>
        </label>

        <div className="flex flex-col gap-2">
          <Button type="submit" className="w-full" disabled={!canLogin}>
            {busy ? t('login.busy') : t('login.button')}
          </Button>
          {busy && (
            <div className="flex flex-col items-center gap-1">
              <p className="text-center text-xs text-muted-foreground">{t('login.browserHint')}</p>
              <Button type="button" variant="link" size="sm" className="h-auto p-0 text-xs" onClick={cancel}>
                {t('login.cancel')}
              </Button>
            </div>
          )}
          {error && <p className="text-center text-xs break-all text-destructive">{error}</p>}
        </div>
      </form>
    </main>
  )
}
