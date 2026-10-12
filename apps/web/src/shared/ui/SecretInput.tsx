/**
 * [INPUT]: 依赖共享 InputGroup 控件、Hugeicons 眼睛图标和国际化文案。
 * [OUTPUT]: 导出 SecretInput：带“显示/隐藏”眼睛按钮的密文输入框，其余 props 透传给 input。
 * [POS]: 凭证值、API Key、Client Secret 等所有密文输入共用；默认密文，点眼睛后明文，由用户自己收回。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
import { useState, type ComponentProps } from 'react'
import { useTranslation } from 'react-i18next'
import { HugeiconsIcon } from '@hugeicons/react'
import { ViewIcon, ViewOffSlashIcon } from '@hugeicons/core-free-icons'
import { InputGroup, InputGroupAddon, InputGroupButton, InputGroupInput } from '@monkeyai/ui/components/input-group'
import { cn } from '@monkeyai/ui/lib/utils'

// 密文框看不见自己填了什么，“Bearer ” 前缀漏没漏、复制时带没带换行都无从核对；眼睛按钮让用户按需核对一眼。
export function SecretInput({ className, disabled, ...props }: Omit<ComponentProps<'input'>, 'type'>) {
  const { t } = useTranslation()
  const [visible, setVisible] = useState(false)
  const label = t(visible ? 'settings.common.hideSecret' : 'settings.common.showSecret')
  return (
    <InputGroup className={cn('bg-background', className)} data-disabled={disabled || undefined}>
      <InputGroupInput type={visible ? 'text' : 'password'} spellCheck={false} autoCapitalize="none" autoComplete="new-password" disabled={disabled} {...props} />
      <InputGroupAddon align="inline-end">
        <InputGroupButton size="icon-xs" disabled={disabled} aria-label={label} title={label} aria-pressed={visible} className="text-muted-foreground hover:text-foreground" onClick={() => setVisible((value) => !value)}>
          <HugeiconsIcon icon={visible ? ViewOffSlashIcon : ViewIcon} size={15} aria-hidden="true" />
        </InputGroupButton>
      </InputGroupAddon>
    </InputGroup>
  )
}
