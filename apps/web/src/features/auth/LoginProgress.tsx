/**
 * [INPUT]: 依赖本次登录的临时链接、共享 DropdownMenu、宿主的浏览器接口、取消动作与剪贴板。
 * [OUTPUT]: 提供登录等待提示、锚定按钮的候选菜单或系统选择器、复制反馈和手动复制入口。
 * [POS]: 登录页与账号设置共用的等待区域；不发起登录，不持久保存链接。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
import { useEffect, useRef, useState } from 'react'
import { useTranslation } from 'react-i18next'
import type { LoginBrowser } from '@monkeyai/host-bridge'
import { Button } from '@monkeyai/ui/components/button'
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger } from '@monkeyai/ui/components/dropdown-menu'
import { Input } from '@monkeyai/ui/components/input'
import { host } from '@/services/host'

function LoginBrowserButton({ url, busy, choose }: { url: string; busy: boolean; choose: (id?: string) => void }) {
  const { t } = useTranslation()
  const [open, setOpen] = useState(false)
  const [browsers, setBrowsers] = useState<LoginBrowser[] | null>(null)
  useEffect(() => {
    if (!open || !host.listLoginBrowsers) return
    let active = true
    void host.listLoginBrowsers(url).then(
      items => { if (active) setBrowsers(items) },
      () => { if (active) setBrowsers([]) },
    )
    return () => { active = false }
  }, [open, url])

  const trigger = <Button type="button" variant="link" size="sm" className="h-auto p-0 text-xs" disabled={busy}
    onClick={host.listLoginBrowsers ? undefined : () => choose()}>{t('login.chooseBrowser')}</Button>
  if (!host.listLoginBrowsers) return trigger
  return <DropdownMenu open={open} onOpenChange={next => { if (next) setBrowsers(null); setOpen(next) }}>
    <DropdownMenuTrigger render={trigger} disabled={busy} />
    <DropdownMenuContent align="start" className="w-max max-w-[min(24rem,90vw)]">
      {browsers?.length ? browsers.map(browser =>
        <DropdownMenuItem key={browser.id} onClick={() => choose(browser.id)}>
          <span className="min-w-0 break-all" dir="auto">{browser.name}</span>
          {browser.isDefault && <span className="ms-auto text-xs text-muted-foreground">{t('settings.common.default')}</span>}
        </DropdownMenuItem>) :
        <DropdownMenuItem disabled>{t(browsers === null ? 'settings.common.loading' : 'login.chooseBrowserFailed')}</DropdownMenuItem>}
    </DropdownMenuContent>
  </DropdownMenu>
}

export function LoginProgress({ url, onCancel, centered = false }: { url: string | null; onCancel: () => void; centered?: boolean }) {
  const { t } = useTranslation()
  const [result, setResult] = useState<{ url: string; copied: boolean } | null>(null)
  const [picker, setPicker] = useState<{ url: string; failed: boolean } | null>(null)
  const chooseBrowser = async (id?: string) => {
    if (!url || !host.chooseLoginBrowser) return
    const request = { url, failed: false }
    setPicker(request)
    try {
      await host.chooseLoginBrowser(url, id)
      setPicker(current => current === request ? null : current)
    } catch {
      setPicker(current => current === request ? { url, failed: true } : current)
    }
  }
  const copySequence = useRef(0)
  const current = result?.url === url ? result : null
  const copy = async () => {
    if (!url) return
    const sequence = ++copySequence.current
    try {
      await navigator.clipboard.writeText(url)
      if (copySequence.current === sequence) setResult({ url, copied: true })
    } catch {
      if (copySequence.current === sequence) setResult({ url, copied: false })
    }
  }

  return (
    <div className={`flex flex-col gap-2 ${centered ? 'items-center text-center' : 'items-start'}`}>
      {url && <p className="text-xs text-muted-foreground">{t('login.browserHint')}</p>}
      <div className={`flex flex-wrap items-center gap-3 ${centered ? 'justify-center' : ''}`}>
        {url && <Button type="button" variant="link" size="sm" className="h-auto p-0 text-xs" onClick={() => void copy()}>
          {t(current?.copied ? 'login.linkCopied' : 'login.copyLink')}
        </Button>}
        {url && host.chooseLoginBrowser && <LoginBrowserButton key={url} url={url}
          busy={picker?.url === url && !picker.failed} choose={id => void chooseBrowser(id)} />}
        <Button type="button" variant="link" size="sm" className="h-auto p-0 text-xs" onClick={onCancel}>
          {t('login.cancel')}
        </Button>
      </div>
      {url && picker?.url === url && picker.failed && <p role="alert" className="text-xs text-destructive">{t('login.chooseBrowserFailed')}</p>}
      {url && current?.copied === false && <div className="w-full">
        <p role="alert" className="mb-1 text-xs text-destructive">{t('login.copyFailed')}</p>
        <Input aria-label={t('login.link')} dir="ltr" readOnly value={url} onFocus={event => event.currentTarget.select()} className="select-text text-xs" />
      </div>}
    </div>
  )
}
