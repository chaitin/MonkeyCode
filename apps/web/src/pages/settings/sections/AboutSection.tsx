/**
 * [INPUT]: 依赖 i18n、按钮、宿主外链能力、共享产品地址与 SupportContacts。
 * [OUTPUT]: 提供微信群与咨询购买、官网、仓库和第三方素材许可入口。
 * [POS]: 设置页的关于分区；咨询来源标为 about，应用版本由更新分区展示。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
import { useTranslation } from 'react-i18next'
import { Button } from '@monkeyai/ui/components/button'
import { host } from '@/services/host'
import { GITHUB_URL, WEBSITE_URL, websiteUrl } from '@/shared/links'
import { SupportContacts } from '@/shared/support/SupportContacts'

// 许可原文都放在权利人自己的站点上，随应用分发的副本在 public/licenses/ 里。
// 小米那份的文件名是中文，这里用编码后的形式，避免宿主侧再做一次转义。
const MISANS_LICENSE_URL =
  'https://hyperos.mi.com/font-download/MiSans%E5%AD%97%E4%BD%93%E7%9F%A5%E8%AF%86%E4%BA%A7%E6%9D%83%E8%AE%B8%E5%8F%AF%E5%8D%8F%E8%AE%AE.pdf'
const JETBRAINS_MONO_LICENSE_URL = 'https://github.com/JetBrains/JetBrainsMono/blob/master/OFL.txt'

function ExternalLink({ url, label }: { url: string; label: string }) {
  return (
    <Button type="button" variant="link" size="xs" className="h-auto p-0 text-xs" onClick={() => void host.openExternal(url).catch(() => {})}>
      {label}
    </Button>
  )
}

function CreditRow({ name, holder, license, url }: { name: string; holder: string; license: string; url: string }) {
  const { t } = useTranslation()
  return (
    <li className="flex flex-wrap items-baseline gap-x-3 gap-y-1 px-4 py-3">
      <span className="text-sm font-medium">{name}</span>
      <span className="text-xs text-muted-foreground">{holder}</span>
      <span className="ml-auto flex items-baseline gap-3">
        <span className="text-xs text-muted-foreground">{license}</span>
        <ExternalLink url={url} label={t('settings.about.viewLicense')} />
      </span>
    </li>
  )
}

/**
 * 关于：联系入口、官网与随包分发的第三方素材。版本号由「更新」展示。
 * MiSans 的许可协议要求"在软件中特别注明使用了 MiSans 字体"，第三方素材那一节就是这个注明。
 */
export function AboutSection() {
  const { t } = useTranslation()
  return (
    <div className="flex min-w-0 flex-col gap-6">
      <SupportContacts placement="about" />
      {/* 官网、仓库和下面的素材列表同一套行样式：左边是名目，右边是链接；链接文字就是域名或仓库名，不点也知道去哪 */}
      <ul className="divide-y rounded-xl border">
        <li className="flex flex-wrap items-baseline gap-x-3 gap-y-1 px-4 py-3">
          <span className="text-sm font-medium">{t('settings.about.website')}</span>
          <span className="ml-auto">
            <ExternalLink url={websiteUrl('about')} label={WEBSITE_URL.replace(/^https?:\/\//, '').replace(/\/$/, '')} />
          </span>
        </li>
        <li className="flex flex-wrap items-baseline gap-x-3 gap-y-1 px-4 py-3">
          <span className="text-sm font-medium">{t('settings.about.github')}</span>
          <span className="ml-auto">
            <ExternalLink url={GITHUB_URL} label={GITHUB_URL.replace(/^https?:\/\/github\.com\//, '')} />
          </span>
        </li>
      </ul>
      <section className="flex flex-col gap-3">
        <h3 className="text-sm font-medium">{t('settings.about.credits')}</h3>
        <ul className="divide-y rounded-xl border">
          <CreditRow name="MiSans Global" holder={t('settings.about.misansHolder')} license={t('settings.about.misansLicense')} url={MISANS_LICENSE_URL} />
          <CreditRow name="JetBrains Mono" holder="JetBrains s.r.o." license={t('settings.about.oflLicense')} url={JETBRAINS_MONO_LICENSE_URL} />
        </ul>
      </section>
    </div>
  )
}
