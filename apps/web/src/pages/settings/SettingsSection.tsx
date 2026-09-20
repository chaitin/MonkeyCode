import { useTranslation } from 'react-i18next'
import { useNavigate } from 'react-router'
import { Button } from '@monkeyai/ui/components/button'
import { accountLabel, useAuth } from '@/entities/account/store'
import type { SettingsSectionId } from '@/features/settings/sections'
import { LOCALES, setLocale } from '@/shared/i18n'
import { notifyError } from '@/shared/notify-error'
import { usePrefs, type Theme } from '@/shared/prefs/store'
import { DiagnosticsSection } from './sections/DiagnosticsSection'
import { ExpertsSection } from './sections/ExpertsSection'
import { ModelsSection } from './sections/ModelsSection'
import { RulesSection } from './sections/RulesSection'
import { SkillsSection } from './sections/SkillsSection'
import { ToolsSection } from './sections/ToolsSection'
import { UpdatesSection } from './sections/UpdatesSection'
import { RefreshResources } from './shared'
import { BrowserConnectionSettings } from '@/features/browser-control/BrowserControl'

const THEMES: Theme[] = ['system', 'light', 'dark']

function AccountSection() {
  const { t } = useTranslation()
  const navigate = useNavigate()
  const account = useAuth((s) => s.account)
  const accounts = useAuth((s) => s.accounts)
  const logout = useAuth((s) => s.logout)
  const switchAccount = useAuth((s) => s.switchAccount)
  const removeAccount = useAuth((s) => s.removeAccount)
  // 宿主侧的退出、切换、移除都可能失败（凭据撤销、目录删除），失败要让用户看到，不能静默
  const report = (err: unknown) => notifyError(err, t('settings.account.actionFailed'))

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
              logout().then(() => navigate('/login', { replace: true })).catch(report)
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
                      switchAccount(a.id).then(() => navigate('/', { replace: true })).catch(report)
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
                    removeAccount(a.id)
                      .then(() => {
                        if (isCurrent) void navigate('/login', { replace: true })
                      })
                      .catch(report)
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

export function SettingsSection({ section }: { section: SettingsSectionId }) {
  const { t } = useTranslation()
  const isResourceSection = ['models', 'skills', 'tools', 'rules', 'experts'].includes(section)

  const SECTIONS: Record<SettingsSectionId, () => React.JSX.Element> = {
    account: AccountSection,
    models: ModelsSection,
    skills: SkillsSection,
    tools: ToolsSection,
    browser: BrowserConnectionSettings,
    rules: RulesSection,
    experts: ExpertsSection,
    appearance: AppearanceSection,
    updates: UpdatesSection,
    diagnostics: DiagnosticsSection,
  }
  const Section = SECTIONS[section]

  return (
    <div className="flex flex-col gap-6">
      <div className="max-w-3xl space-y-2">
        <div className="flex items-center justify-between gap-3">
          <h2 className="text-lg font-semibold">{t(`settings.sections.${section}`)}</h2>
          {isResourceSection && <RefreshResources />}
        </div>
        {isResourceSection && <p className="text-sm leading-relaxed text-muted-foreground">{t(`settings.${section}.hint`)}</p>}
      </div>
      <Section />
    </div>
  )
}
