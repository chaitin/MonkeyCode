/**
 * [INPUT]: 依赖本次登录的临时授权链接、取消动作与浏览器剪贴板。
 * [OUTPUT]: 提供登录等待提示、最近一次复制的反馈和复制失败时的手动选择入口。
 * [POS]: 登录页与账号设置共用的等待区域；不发起登录，不持久保存链接。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
import { useRef, useState } from 'react'
import { useTranslation } from 'react-i18next'
import { Button } from '@monkeyai/ui/components/button'
import { Input } from '@monkeyai/ui/components/input'

export function LoginProgress({ url, onCancel, centered = false }: { url: string | null; onCancel: () => void; centered?: boolean }) {
  const { t } = useTranslation()
  const [result, setResult] = useState<{ url: string; copied: boolean } | null>(null)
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
      <div className="flex items-center gap-3">
        {url && <Button type="button" variant="link" size="sm" className="h-auto p-0 text-xs" onClick={() => void copy()}>
          {t(current?.copied ? 'login.linkCopied' : 'login.copyLink')}
        </Button>}
        <Button type="button" variant="link" size="sm" className="h-auto p-0 text-xs" onClick={onCancel}>
          {t('login.cancel')}
        </Button>
      </div>
      {url && current?.copied === false && <div className="w-full">
        <p role="alert" className="mb-1 text-xs text-destructive">{t('login.copyFailed')}</p>
        <Input aria-label={t('login.link')} dir="ltr" readOnly value={url} onFocus={event => event.currentTarget.select()} className="select-text text-xs" />
      </div>}
    </div>
  )
}
