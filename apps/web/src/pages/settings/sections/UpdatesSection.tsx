/**
 * [INPUT]: 依赖当前服务器品牌、宿主更新状态、自动下载选项、可按界面语言显示的错误原因、共享产品地址与 SupportContacts。
 * [OUTPUT]: 展示版本卡片（可复制的应用版本、更新操作、更新偏好与日志入口）、联系格子（微信群、咨询购买、官网、仓库）、第三方素材许可。
 * [POS]: 设置的更新分区，同时承担「关于」的内容；版本日志由独立更新弹窗承载，官网与咨询来源仍标为 about。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
import { useEffect, useState } from 'react'
import { useTranslation } from 'react-i18next'
import { HugeiconsIcon } from '@hugeicons/react'
import { ArrowUpRight01Icon, GithubIcon, Globe02Icon } from '@hugeicons/core-free-icons'
import type { AppInfo } from '@monkeyai/host-bridge'
import { Button } from '@monkeyai/ui/components/button'
import { cn } from '@monkeyai/ui/lib/utils'
import { friendlyError } from '@/shared/errors'
import { oemBrand } from '@/entities/branding/oem'
import { BrandLogo } from '@/entities/branding/BrandLogo'
import { useBranding } from '@/entities/branding/useBranding'
import { host } from '@/services/host'
import { GITHUB_URL, WEBSITE_URL, websiteUrl } from '@/shared/links'
import { SupportContacts, SupportItem } from '@/shared/support/SupportContacts'
import { useUpdateStatus } from '@/features/updates/useUpdateStatus'
import { useUpdateDialog } from '@/features/updates/dialog-store'
import { AutoDownloadOption } from '@/features/updates/AutoDownloadOption'
import { UpdateAction } from '@/features/updates/UpdateAction'
import { unavailableMessage } from '@/features/updates/unavailable'
import { SectionHint } from '../shared'

// 许可原文都放在权利人自己的站点上，随应用分发的副本在 public/licenses/ 里。
// 小米那份的文件名是中文，这里用编码后的形式，避免宿主侧再做一次转义。
const MISANS_LICENSE_URL =
  'https://hyperos.mi.com/font-download/MiSans%E5%AD%97%E4%BD%93%E7%9F%A5%E8%AF%86%E4%BA%A7%E6%9D%83%E8%AE%B8%E5%8F%AF%E5%8D%8F%E8%AE%AE.pdf'
const JETBRAINS_MONO_LICENSE_URL = 'https://github.com/JetBrains/JetBrainsMono/blob/master/OFL.txt'

function openExternal(url: string) {
  void host.openExternal(url).catch(() => {})
}

/** 素材行尾的「许可原文」外链。负右边距抵掉按钮内边距，箭头与行的右缘对齐。 */
function LinkAction({ url, label }: { url: string; label: string }) {
  return (
    <Button type="button" variant="ghost" size="xs" className="-me-2 shrink-0 font-normal text-muted-foreground" onClick={() => openExternal(url)}>
      {label}
      <HugeiconsIcon icon={ArrowUpRight01Icon} size={12} aria-hidden="true" />
    </Button>
  )
}

function CreditRow({ name, fontClass, holder, license, url }: { name: string; fontClass: string; holder: string; license: string; url: string }) {
  const { t } = useTranslation()
  return (
    <li className="flex items-center gap-4 px-4 py-3">
      {/* 用素材本身写一个字样，一眼看出是哪套字体；尺寸与联系列表的图标一致 */}
      <span className={cn('flex size-9 shrink-0 items-center justify-center rounded-lg bg-muted text-sm text-foreground/80', fontClass)} aria-hidden="true">Aa</span>
      <div className="min-w-0 flex-1 space-y-0.5">
        <p className="text-sm font-medium">{name}</p>
        <p className="text-xs text-muted-foreground">{holder} · {license}</p>
      </div>
      <LinkAction url={url} label={t('settings.about.viewLicense')} />
    </li>
  )
}

/**
 * 更新与关于合在一页：版本卡片收齐所有更新信息，下面是联系列表与随包分发的第三方素材。
 * MiSans 的许可协议要求"在软件中特别注明使用了 MiSans 字体"，第三方素材那一节就是这个注明。
 */
export function UpdatesSection() {
  const { t } = useTranslation()
  const { productName } = useBranding()
  const [info, setInfo] = useState<AppInfo | null>(null)
  const [error, setError] = useState('')
  const { status, check } = useUpdateStatus()
  const show = useUpdateDialog(state => state.show)
  useEffect(() => {
    let active = true
    void host.getAppInfo().then(value => { if (active) setInfo(value) }).catch(() => {})
    return () => { active = false }
  }, [])

  const unavailable = status.state === 'unsupported' || status.state === 'unconfigured'
  const unavailableKey = unavailableMessage(status, host.platform)
  return (
    <div className="flex min-w-0 flex-col gap-6">
      {/* 版本卡片：上面是应用与更新入口，分隔线下是自动下载、不支持说明和日志入口，更新相关的都在这一张里 */}
      <div className="rounded-xl border">
        <div className="flex flex-wrap items-center gap-4 p-4">
          <BrandLogo alt="" draggable={false} className="size-11 shrink-0 rounded-xl" />
          <div className="min-w-0 flex-1 space-y-0.5">
            <p className="font-medium">{productName}</p>
            <p className="text-xs text-muted-foreground select-text">{t('settings.updates.currentVersion', { version: info?.version ?? '—' })}</p>
          </div>
          <UpdateAction status={status} check={check} />
        </div>
        <div className="space-y-3 border-t p-4">
          {unavailableKey ? <SectionHint>{t(unavailableKey)}</SectionHint> : (
            <div className="space-y-2">
              <AutoDownloadOption enabled={status.autoDownload ?? false} onError={setError} />
              <SectionHint>{t(status.autoDownload ? 'settings.updates.autoDownloadHint' : 'settings.updates.askBeforeDownloadHint')}</SectionHint>
            </div>
          )}
          {status.version && (
            <div className="flex flex-wrap items-center gap-x-4 gap-y-2 text-xs text-muted-foreground">
              <span className="select-text">{t(status.skipped ? 'settings.updates.skipped' : status.state === 'none' ? 'settings.updates.latest' : 'settings.updates.available', { version: status.version })}</span>
              <Button variant="link" size="xs" className="h-auto p-0 text-xs" onClick={() => show(status.state === 'none' ? 'notes' : 'update')}>{t('settings.updates.viewNotes')}</Button>
              <Button variant="link" size="xs" className="h-auto p-0 text-xs" onClick={() => show('history')}>{t('settings.updates.viewHistory')}</Button>
            </div>
          )}
          {error && <p role="alert" className="text-sm text-destructive">{friendlyError(error, t)}</p>}
        </div>
      </div>
      {oemBrand().id === 'default' && (
        <section className="flex flex-col gap-3">
          <h3 className="text-sm font-medium">{t('settings.about.contact')}</h3>
          <SupportContacts placement="about">
            <SupportItem icon={Globe02Icon} title={t('settings.about.website')} detail={WEBSITE_URL.replace(/^https?:\/\//, '').replace(/\/$/, '')} onClick={() => openExternal(websiteUrl('about'))} />
            <SupportItem icon={GithubIcon} title={t('settings.about.github')} detail={GITHUB_URL.replace(/^https?:\/\/github\.com\//, '')} onClick={() => openExternal(GITHUB_URL)} />
          </SupportContacts>
        </section>
      )}
      <section className="flex flex-col gap-3">
        <h3 className="text-sm font-medium">{t('settings.about.credits')}</h3>
        <ul className="divide-y rounded-xl border">
          <CreditRow name="MiSans Global" fontClass="font-sans" holder={t('settings.about.misansHolder')} license={t('settings.about.misansLicense')} url={MISANS_LICENSE_URL} />
          <CreditRow name="JetBrains Mono" fontClass="font-mono" holder="JetBrains s.r.o." license={t('settings.about.oflLicense')} url={JETBRAINS_MONO_LICENSE_URL} />
        </ul>
      </section>
    </div>
  )
}
