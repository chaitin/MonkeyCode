import { useTranslation } from 'react-i18next'
import { Navigate, useNavigate, useParams } from 'react-router'
import { Button } from '@monkeyai/ui/components/button'
import { accountLabel, useAuth } from '@/features/auth/store'
import { SETTINGS_SECTIONS, type SettingsSectionId } from '@/features/settings/sections'
import { LOCALES, setLocale } from '@/shared/i18n'
import { usePrefs, type Theme } from '@/shared/prefs/store'

const THEMES: Theme[] = ['system', 'light', 'dark']

function AccountSection() {
  const { t } = useTranslation()
  const navigate = useNavigate()
  const account = useAuth((s) => s.account)
  const accounts = useAuth((s) => s.accounts)
  const logout = useAuth((s) => s.logout)
  const switchAccount = useAuth((s) => s.switchAccount)
  const removeAccount = useAuth((s) => s.removeAccount)

  return (
    <div className="flex max-w-xl flex-col gap-8">
      <section className="flex flex-col gap-3">
        <dl className="grid grid-cols-[auto_1fr] gap-x-8 gap-y-3 text-sm">
          <dt className="text-muted-foreground">{t('settings.account.user')}</dt>
          <dd>{account?.user.name ?? t('settings.account.notLoggedIn')}</dd>
          <dt className="text-muted-foreground">{t('settings.account.server')}</dt>
          <dd>
            {account ? (
              <>
                <span>{t(account.server.kind === 'official' ? 'login.official' : 'login.private')}</span>
                <span className="ml-2 text-muted-foreground">{account.server.url}</span>
              </>
            ) : (
              '-'
            )}
          </dd>
        </dl>
        <div>
          <Button
            variant="outline"
            size="sm"
            onClick={() => {
              void logout().then(() => navigate('/login', { replace: true }))
            }}
          >
            {t('nav.logout')}
          </Button>
        </div>
      </section>

      <section className="flex flex-col gap-3">
        <h3 className="text-sm font-medium">{t('settings.account.accounts')}</h3>
        <p className="text-xs text-muted-foreground">{t('settings.account.accountsHint')}</p>
        <ul className="divide-y rounded-md border">
          {accounts.map((a) => {
            const label = accountLabel(a)
            const isCurrent = a.id === account?.id
            return (
              <li key={a.id} className="flex items-center gap-3 px-3 py-2 text-sm">
                <span className="flex min-w-0 flex-1 flex-col">
                  <span className="truncate">
                    {label.name}
                    {isCurrent && <span className="ml-2 text-xs text-primary">{t('settings.account.current')}</span>}
                  </span>
                  <span className="truncate text-xs text-muted-foreground">{label.host}</span>
                </span>
                {!isCurrent && (
                  <Button
                    variant="ghost"
                    size="sm"
                    onClick={() => {
                      void switchAccount(a.id).then(() => navigate('/', { replace: true }))
                    }}
                  >
                    {t('settings.account.switch')}
                  </Button>
                )}
                <Button
                  variant="ghost"
                  size="sm"
                  className="text-destructive"
                  onClick={() => {
                    void removeAccount(a.id).then(() => {
                      if (isCurrent) navigate('/login', { replace: true })
                    })
                  }}
                >
                  {t('settings.account.remove')}
                </Button>
              </li>
            )
          })}
        </ul>
        <div>
          <Button variant="outline" size="sm" onClick={() => navigate('/login?add=1')}>
            {t('nav.addAccount')}
          </Button>
        </div>
      </section>
    </div>
  )
}

function AppearanceSection() {
  const { t } = useTranslation()
  const theme = usePrefs((s) => s.theme)
  const locale = usePrefs((s) => s.locale)
  const update = usePrefs((s) => s.update)

  return (
    <div className="flex max-w-xl flex-col gap-8">
      <section className="flex flex-col gap-3">
        <h3 className="text-sm font-medium">{t('settings.appearance.theme')}</h3>
        <div className="flex gap-2">
          {THEMES.map((v) => (
            <Button key={v} size="sm" variant={theme === v ? 'default' : 'outline'} onClick={() => update({ theme: v })}>
              {t(`settings.appearance.${v}`)}
            </Button>
          ))}
        </div>
      </section>
      <section className="flex flex-col gap-3">
        <h3 className="text-sm font-medium">{t('settings.appearance.language')}</h3>
        <div className="flex gap-2">
          {LOCALES.map((l) => (
            <Button
              key={l.value}
              size="sm"
              variant={locale === l.value ? 'default' : 'outline'}
              onClick={() => {
                update({ locale: l.value })
                setLocale(l.value)
              }}
            >
              {l.label}
            </Button>
          ))}
        </div>
      </section>
    </div>
  )
}

export function SettingsSection() {
  const { t } = useTranslation()
  const { section } = useParams()
  const known = SETTINGS_SECTIONS.some((s) => s.id === section)
  if (!known) return <Navigate to="/settings/account" replace />
  const id = section as SettingsSectionId

  return (
    <div className="flex flex-col gap-6">
      <h2 className="text-lg font-semibold">{t(`settings.sections.${id}`)}</h2>
      {id === 'appearance' ? (
        <AppearanceSection />
      ) : id === 'account' ? (
        <AccountSection />
      ) : (
        <p className="text-sm text-muted-foreground">{t('settings.placeholder')}</p>
      )}
    </div>
  )
}
