import { translator, type Messages } from "@/i18n/translate"
import { ArrowRight, ArrowUpRight, Megaphone, X } from "lucide-react"
import { Dialog } from "radix-ui"
import { Button, ButtonLink } from "@/components/ui/button"
import { promotion } from "@/lib/promotion"

export function PromotionBanner({ messages, previewConsultHref }: { messages: Messages; previewConsultHref?: string }) {
  const t = translator(messages)
  const isPreview = Boolean(previewConsultHref)
  const [beforeCloud, afterCloud] = isPreview ? t("此券由 {cloud} 发放，满 US$400 减 US$200。").split("{cloud}") : []
  const label = isPreview ? t("企业专属优惠") : t(promotion.label)
  const banner = isPreview ? t("价值 US$200 的算力优惠券") : t(promotion.banner)
  const details = t("查看详情")
  return (
    <Dialog.Root>
      <Dialog.Trigger asChild>
        <button type="button" className="promotion-banner" aria-label={isPreview ? `${label}: ${banner}. ${details}` : banner}>
          <span className="promotion-banner-inner">
            <span className="promotion-banner-label"><Megaphone aria-hidden="true" />{label}</span>
            <span className="promotion-banner-copy">{isPreview && <span className="promotion-banner-mobile-label">{label}</span>}{banner}</span>
            <span className="promotion-banner-action">{details}<ArrowRight aria-hidden="true" /></span>
          </span>
        </button>
      </Dialog.Trigger>
      <Dialog.Portal>
        <Dialog.Overlay className="promotion-overlay" />
        <Dialog.Content className="promotion-dialog">
          <Dialog.Title className="promotion-title">{isPreview ? banner : t(promotion.title)}</Dialog.Title>
          <Dialog.Description className="promotion-description">
            {isPreview ? (
              <>{t("此优惠仅供企业。请联系销售了解领取条件及方式。")}
                <small className="promotion-note">
                  {beforeCloud}<a href={promotion.cloud.href} target="_blank" rel="noopener noreferrer">{t("百智云")}</a>{afterCloud}
                </small>
              </>
            ) : (
              <>{t(promotion.description)}
                <small className="promotion-note">{!messages && '补贴以'}<a href={promotion.cloud.href} target="_blank" rel="noopener noreferrer">{t(promotion.cloud.label)}</a>{messages ? ' · ' : '「'}{t(promotion.coupon)}{!messages && '」优惠券形式发放。'}</small>
              </>
            )}
          </Dialog.Description>
          <Dialog.Close asChild>
            <Button variant="ghost" size="icon" className="promotion-close" aria-label={t("关闭活动详情")}>
              <X aria-hidden="true" />
            </Button>
          </Dialog.Close>
          <div className="promotion-actions">
            <Dialog.Close asChild>
              <ButtonLink href={previewConsultHref ?? promotion.link.href} target="_blank" rel="noopener noreferrer">
                {isPreview ? t("咨询购买") : t(promotion.link.label)}<ArrowUpRight aria-hidden="true" />
              </ButtonLink>
            </Dialog.Close>
          </div>
        </Dialog.Content>
      </Dialog.Portal>
    </Dialog.Root>
  )
}
