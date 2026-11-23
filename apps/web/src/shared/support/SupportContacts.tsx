/**
 * [INPUT]: 依赖共享弹窗、按钮、i18n、宿主外链、consultUrl 与随包二维码；调用方传入 placement，默认布局可追加格子。
 * [OUTPUT]: 提供 SupportContacts（微信群、二维码放大与咨询购买入口）与格子 SupportItem。
 * [POS]: 设置更新页与反馈共用的联系入口；placement 标记咨询来源，compact 仅控制布局。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
import { useState, type ComponentProps, type ReactNode } from 'react'
import { useTranslation } from 'react-i18next'
import { HugeiconsIcon } from '@hugeicons/react'
import { ArrowUpRight01Icon, CustomerService01Icon, QrCodeIcon, WechatIcon } from '@hugeicons/core-free-icons'
import { Button } from '@monkeyai/ui/components/button'
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from '@monkeyai/ui/components/dialog'
import { host } from '@/services/host'
import { consultUrl } from '@/shared/links'
import { notifyError } from '@/shared/notify-error'
import wechatGroupQr from './wechat-group.png'
import { oemBrand } from '@/entities/branding/oem'
import { lazy, Suspense } from 'react'


/**
 * 受限 Markdown 用独立命名空间渲染：不注册 image / mermaid，解析层也不会有这类 token。
 * 懒加载是为了不让反馈弹窗等不相关路径把 markstream 拖进首屏。
 */
const OemSupportMarkdown = lazy(async () => {
  const { Markdown } = await import('@/shared/markdown/Markdown')
  return { default: ({ text }: { text: string }) => <Markdown text={text} variant="document" /> }
})

/**
 * 取当前 profile 的技术支持 Markdown（按界面语言）。
 * 没有配置时返回 null，调用方回落到内置格子。
 */
export function oemSupportFor(locale: string | undefined): string | null {
  const brand = oemBrand()
  if (!brand.support) return null
  const text = (locale ?? '').toLowerCase().startsWith('zh') ? brand.support.zh : brand.support.en
  return text && text.trim() ? text : null
}

function IconTile({ icon }: { icon: typeof WechatIcon }) {
  return (
    <span className="flex size-9 shrink-0 items-center justify-center rounded-lg bg-primary-text/10 text-primary-text" aria-hidden="true">
      <HugeiconsIcon icon={icon} size={20} />
    </span>
  )
}

/**
 * 默认布局的格子：整格是一个按钮，左边图标，中间标题和一行说明，右边小图标提示点开会发生什么（外链箭头或二维码）。
 * 调用方追加的格子（官网、仓库）也用它。格子铺实底色，网格的 1px 间隙露出边框色当分隔线，悬浮只混一点前景色，不用半透明。
 */
export function SupportItem({ icon, title, detail, trailing = ArrowUpRight01Icon, ...props }: { icon: typeof WechatIcon; title: string; detail: string; trailing?: typeof WechatIcon } & Omit<ComponentProps<'button'>, 'type' | 'title'>) {
  return (
    <button
      type="button"
      {...props}
      className="flex min-w-0 items-center gap-3 bg-background px-4 py-3 text-start transition-colors outline-none hover:bg-[color-mix(in_oklch,var(--background),var(--foreground)_4%)] focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-inset"
    >
      <IconTile icon={icon} />
      <span className="min-w-0 flex-1">
        <span className="block truncate text-sm font-medium">{title}</span>
        <span className="block truncate text-xs text-muted-foreground">{detail}</span>
      </span>
      <HugeiconsIcon icon={trailing} size={16} aria-hidden="true" className="shrink-0 text-muted-foreground" />
    </button>
  )
}

export function SupportContacts({ placement, compact = false, children }: { placement: 'about' | 'feedback'; compact?: boolean; children?: ReactNode }) {
  const { t, i18n } = useTranslation()
  const [previewOpen, setPreviewOpen] = useState(false)
  const openConsult = () => void host.openExternal(consultUrl(placement)).catch(error => notifyError(error))
  /*
   * 只有在「关于」页才让 profile 的支持信息整块替换默认格子。
   * 反馈弹窗的联系入口是「提交失败后去哪求助」的兜底，语义不同：
   * 客户写了「请致电…」之后，反馈失败的用户会被引导去打电话而不是重试提交。
   */
  // 用 i18n 的当前语言而不是 document.documentElement.lang：后者是 index.html 里写死的
  // zh-CN，切换界面语言后不会变，support 会永远显示中文。
  const oemSupport = placement === 'about' ? oemSupportFor(i18n.language) : null
  if (oemSupport) {
    return (
      <div className="rounded-xl border p-4">
        <div className="markdown text-sm">
          <Suspense fallback={null}>
            <OemSupportMarkdown text={oemSupport} />
          </Suspense>
        </div>
      </div>
    )
  }
  return (
    <>
      {compact ? (
        <div className="grid min-w-0 grid-cols-1 gap-5">
          <section aria-label={t('support.communityTitle')} className="flex min-w-0 flex-col gap-4">
            <div className="flex min-w-32 items-center gap-3">
              <IconTile icon={WechatIcon} />
              <h3 className="text-sm font-medium">{t('support.communityTitle')}</h3>
            </div>
            <button
              type="button"
              aria-label={t('support.enlargeQr')}
              aria-haspopup="dialog"
              className="mx-auto flex cursor-zoom-in items-center rounded-lg outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-4 focus-visible:ring-offset-background"
              onClick={() => setPreviewOpen(true)}
            >
              {/* ---- 二维码保留原图与白色静区，深色主题也不反相。 ---- */}
              <span className="rounded-lg bg-white p-2">
                <img src={wechatGroupQr} alt={t('support.qrAlt')} width={396} height={396} className="size-36" draggable={false} />
              </span>
            </button>
          </section>
          <section aria-label={t('support.consultTitle')} className="flex min-w-0 flex-col gap-4 border-t border-border pt-5">
            <div className="flex items-center gap-3">
              <IconTile icon={CustomerService01Icon} />
              <h3 className="text-sm font-medium">{t('support.consultTitle')}</h3>
            </div>
            <p className="text-xs leading-relaxed text-muted-foreground">{t('support.consultHint')}</p>
            <Button type="button" variant="outline" className="mt-auto w-full justify-between" onClick={openConsult}>
              {t('support.consultAction')}
              <HugeiconsIcon icon={ArrowUpRight01Icon} size={16} aria-hidden="true" />
            </Button>
          </section>
        </div>
      ) : (
        // 等高格子，容器够宽两列、窄了一列；二维码收进放大弹窗，格子里只留二维码图标，不让它压过页面主体。
        <div className="@container min-w-0">
          <div className="grid gap-px overflow-hidden rounded-xl border bg-border @lg:grid-cols-2">
            <SupportItem icon={WechatIcon} title={t('support.communityTitle')} detail={t('support.scanHint')} trailing={QrCodeIcon} aria-haspopup="dialog" onClick={() => setPreviewOpen(true)} />
            <SupportItem icon={CustomerService01Icon} title={t('support.consultTitle')} detail={t('support.consultHint')} onClick={openConsult} />
            {children}
          </div>
        </div>
      )}
      <Dialog open={previewOpen} onOpenChange={setPreviewOpen}>
        <DialogContent className="sm:max-w-sm" closeLabel={t('support.closeQr')}>
          <DialogHeader>
            <DialogTitle>{t('support.communityTitle')}</DialogTitle>
            <DialogDescription>{t('support.scanHint')}</DialogDescription>
          </DialogHeader>
          <div className="mx-auto w-full max-w-80 rounded-xl bg-white p-4">
            <img src={wechatGroupQr} alt={t('support.qrAlt')} width={396} height={396} className="h-auto w-full" draggable={false} />
          </div>
        </DialogContent>
      </Dialog>
    </>
  )
}
