/**
 * [INPUT]: 接收服务器地址草稿、变更回调及登录等待状态。
 * [OUTPUT]: 提供单一服务器地址输入，展示统一校验结果。
 * [POS]: 登录入口的地址表单；不选择服务器类型，解析交给 servers.ts。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
import type { ReactNode } from 'react'
import { useTranslation } from 'react-i18next'
import { Input } from '@monkeyai/ui/components/input'
import { Label } from '@monkeyai/ui/components/label'
import { resolveServer } from './servers'

// 首次登录与添加账号共用地址输入；组件不持有草稿，校验统一调用 resolveServer。
export function ServerPicker({ value, onChange, disabled, hint }: {
  value: string
  onChange: (next: string) => void
  disabled?: boolean
  /** 地址下方的额外提示，例如"该服务器已有账号" */
  hint?: ReactNode
}) {
  const { t } = useTranslation()
  const { invalid, insecure } = resolveServer(value)

  return (
    <div className="flex flex-col gap-2">
      <Label>{t('login.server')}</Label>
      <div className="flex flex-col gap-1.5">
        <Input
          type="text"
          inputMode="url"
          dir="ltr"
          autoComplete="url"
          disabled={disabled}
          placeholder={t('login.privatePlaceholder')}
          value={value}
          onChange={(e) => onChange(e.target.value)}
          aria-invalid={invalid || undefined}
          aria-label={t('login.privateUrl')}
        />
        <p className={insecure ? 'text-xs text-amber-600 dark:text-amber-400' : 'text-xs text-muted-foreground'}>
          {invalid ? t('login.invalidUrl') : insecure ? t('login.insecureHint') : t('login.privateHint')}
        </p>
      </div>
      {hint}
    </div>
  )
}
