/**
 * [INPUT]: 依赖账号投影、服务器选择、品牌查询与浏览器登录流程。
 * [OUTPUT]: 提供首次登录、添加账号与本机账号继续登录的页面。
 * [POS]: 登录入口；品牌跟随待登录账号或输入草稿，查询不阻塞登录。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
import { useState } from 'react'
import { useTranslation } from 'react-i18next'
import { useNavigate } from 'react-router'
import { HugeiconsIcon } from '@hugeicons/react'
import { ArrowLeft01Icon } from '@hugeicons/core-free-icons'
import type { AccountSummary } from '@monkeyai/host-bridge'
import { BrandLogo } from '@/shared/ui/BrandLogo'
import { Button } from '@monkeyai/ui/components/button'
import { Checkbox } from '@monkeyai/ui/components/checkbox'
import { AccountPicker } from '@/features/auth/AccountPicker'
import { LegalLinks } from '@/features/auth/LegalLinks'
import { ServerPicker } from '@/features/auth/ServerPicker'
import { draftFrom, resolveServer } from '@/features/auth/servers'
import { useSignIn, type SignInResult } from '@/features/auth/useSignIn'
import { useAuth } from '@/entities/account/store'
import { useBranding, useBrandingTitle } from '@/entities/branding/useBranding'
import { LanguageSwitch } from '@/shared/i18n/LanguageSwitch'

// 登录页有两种来客：没登录的（默认入口），和从设置里点"添加账号"过来的（/login?add=1，见 router）。
// 后者身上还有一个账号，所以要能原路返回设置，当前账号也在列表里标出来，别以为自己被登出了。
export function LoginPage() {
  const { t } = useTranslation()
  const navigate = useNavigate()
  const account = useAuth((s) => s.account)
  const lastServer = useAuth((s) => s.lastServer)
  const accounts = useAuth((s) => s.accounts)
  const signIn = useSignIn()

  const [draft, setDraft] = useState(() => draftFrom(lastServer))
  const [agreed, setAgreed] = useState(false)
  const [pending, setPending] = useState<string | null>(null)

  const adding = account !== null
  const { server } = resolveServer(draft)
  const pendingServer = accounts.find(a => a.id === pending)?.server
  const branding = useBranding(pendingServer ?? server, pendingServer ? 0 : 300)
  useBrandingTitle(branding)
  const canLogin = agreed && !signIn.busy && server !== null
  // 同一个服务器可以有多个账号，不拦截，只提醒登录同一个人会直接切过去
  const taken = server ? accounts.filter((a) => a.server.url === server.url) : []

  const back = () => navigate({ pathname: '/', search: '?settings=account' }, { replace: true })

  // 登录成功就回工作台；换没换账号都一样，添加账号进来的人不该被留在登录页
  const done = (result: SignInResult) => {
    setPending(null)
    if (result === 'switched' || (adding && result === 'same')) void navigate('/', { replace: true })
  }

  // 本机已有账号点一下就继续：退出登录只是删掉凭证、账号还在，没必要重填私有化地址。
  // 这些账号在本机登录过，协议也同意过，所以这条路径不走下面的勾选。
  const pick = (target: AccountSummary) => {
    setPending(target.id)
    void signIn.switchTo(target.id).then(done)
  }

  const submit = () => {
    if (!canLogin || !server) return
    void signIn.signIn(server).then(done)
  }

  return (
    <main className="app-viewport relative mt-(--titlebar-height) flex items-center justify-center bg-background text-foreground">
      {adding && (
        <Button variant="ghost" size="sm" className="absolute top-4 left-4" disabled={signIn.busy} onClick={back}>
          <HugeiconsIcon icon={ArrowLeft01Icon} size={16} />
          {t('login.backToApp')}
        </Button>
      )}
      <LanguageSwitch className="absolute top-4 right-4" />

      {/* noValidate：地址允许不带协议，校验由 resolveServer 做，不让浏览器的 type=url 规则拦截提交 */}
      <form
        noValidate
        className="flex w-[440px] flex-col gap-6"
        onSubmit={(e) => {
          e.preventDefault()
          submit()
        }}
      >
        <div className="flex flex-col items-center gap-3 text-center">
          <BrandLogo alt={branding.productName} className="size-16" draggable={false} />
          <div className="min-w-0 max-w-full break-words">
            <h1 className="text-lg font-semibold">{adding ? t('nav.addAccount') : t('branding.signIn', { productName: branding.productName })}</h1>
            {branding.workspaceName && <p className="mt-1 text-sm font-medium">{branding.workspaceName}</p>}
            <p className="mt-1 text-sm text-muted-foreground">{t(adding ? 'settings.account.addSwitchHint' : 'login.subtitle')}</p>
          </div>
        </div>

        {accounts.length > 0 && (
          <div className="flex flex-col gap-2">
            <p className="text-sm font-medium">{t('login.localAccounts')}</p>
            <AccountPicker
              accounts={accounts}
              currentId={account?.id ?? null}
              onPick={pick}
              busyId={pending}
              disabled={signIn.busy}
              pickLabel={(a, name) => t(a.loggedIn ? 'login.continueAs' : 'settings.account.reLoginAs', { name })}
            />
            <div className="flex items-center gap-3 pt-1 text-xs text-muted-foreground">
              <span className="h-px flex-1 bg-border" />
              {t('login.orNewServer')}
              <span className="h-px flex-1 bg-border" />
            </div>
          </div>
        )}

        <ServerPicker
          value={draft}
          onChange={setDraft}
          disabled={signIn.busy}
          hint={taken.length === 0 ? null : (
            <p className="text-xs text-muted-foreground">
              {taken.length === 1
                ? t('settings.account.serverTaken', { name: taken[0]!.user.name })
                : t('settings.account.serverTakenMany', { count: taken.length })}
            </p>
          )}
        />

        <label className="flex cursor-pointer items-center gap-2 text-xs text-muted-foreground select-none">
          <Checkbox checked={agreed} onCheckedChange={(checked) => setAgreed(checked === true)} />
          <span className="whitespace-nowrap">
            {t('login.agreePrefix')}
            <LegalLinks />
          </span>
        </label>

        <div className="flex flex-col gap-2">
          <Button type="submit" className="w-full" disabled={!canLogin}>
            {signIn.busy ? t('login.busy') : t('login.button')}
          </Button>
          {signIn.busy && (
            <div className="flex flex-col items-center gap-1">
              <p className="text-center text-xs text-muted-foreground">{t('login.browserHint')}</p>
              <Button type="button" variant="link" size="sm" className="h-auto p-0 text-xs" onClick={signIn.cancel}>
                {t('login.cancel')}
              </Button>
            </div>
          )}
          {signIn.error && <p className="text-center text-xs break-all text-destructive">{signIn.error}</p>}
        </div>
      </form>
    </main>
  )
}
