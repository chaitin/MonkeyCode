import { useTranslation } from 'react-i18next'
import { Button } from '@monkeyai/ui/components/button'
import { host } from '@/services/host'
import { PRIVACY_URL, TERMS_URL } from './servers'

function LegalLink({ url, label }: { url: string; label: string }) {
  return (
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
}

/** 登录页勾选项里的《用户协议》和《隐私政策》两个外链：用系统浏览器打开，不在应用内导航 */
export function LegalLinks() {
  const { t } = useTranslation()
  return (
    <>
      <LegalLink url={TERMS_URL} label={t('login.terms')} />
      {t('login.and')}
      <LegalLink url={PRIVACY_URL} label={t('login.privacy')} />
    </>
  )
}
