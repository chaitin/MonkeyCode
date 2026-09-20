import type { ReactNode } from 'react'
import { useTranslation } from 'react-i18next'
import type { ServerKind } from '@monkeyai/host-bridge'
import { Input } from '@monkeyai/ui/components/input'
import { Label } from '@monkeyai/ui/components/label'
import { ToggleGroup, ToggleGroupItem } from '@monkeyai/ui/components/toggle-group'
import { OFFICIAL_SERVER_URL, resolveServer, type ServerDraft } from './servers'

// 登录页和设置里的"添加账号"共用同一套服务器输入。组件不持有状态，校验一律走 resolveServer，
// 两边不会各自长出一套规则。
export function ServerPicker({ value, onChange, disabled, hint }: {
  value: ServerDraft
  onChange: (next: ServerDraft) => void
  disabled?: boolean
  /** 地址下方的额外提示，例如"该服务器已有账号" */
  hint?: ReactNode
}) {
  const { t } = useTranslation()
  const { invalid, insecure } = resolveServer(value)

  return (
    <div className="flex flex-col gap-2">
      <Label>{t('login.server')}</Label>
      <ToggleGroup
        variant="outline"
        className="w-full"
        value={[value.kind]}
        onValueChange={(next) => {
          const kind = (next as ServerKind[])[0]
          if (kind) onChange({ ...value, kind })
        }}
      >
        <ToggleGroupItem value="official" className="flex-1" disabled={disabled}>
          {t('login.official')}
        </ToggleGroupItem>
        <ToggleGroupItem value="private" className="flex-1" disabled={disabled}>
          {t('login.private')}
        </ToggleGroupItem>
      </ToggleGroup>
      {value.kind === 'official' ? (
        <p className="text-xs text-muted-foreground">{OFFICIAL_SERVER_URL}</p>
      ) : (
        <div className="flex flex-col gap-1.5">
          <Input
            type="text"
            inputMode="url"
            autoComplete="url"
            disabled={disabled}
            placeholder={t('login.privatePlaceholder')}
            value={value.url}
            onChange={(e) => onChange({ ...value, url: e.target.value })}
            aria-invalid={invalid || undefined}
            aria-label={t('login.privateUrl')}
          />
          <p className={insecure ? 'text-xs text-amber-600 dark:text-amber-400' : 'text-xs text-muted-foreground'}>
            {invalid ? t('login.invalidUrl') : insecure ? t('login.insecureHint') : t('login.privateHint')}
          </p>
        </div>
      )}
      {hint}
    </div>
  )
}
