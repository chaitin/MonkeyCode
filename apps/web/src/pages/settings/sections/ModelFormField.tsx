/**
 * [INPUT]: 依赖共享的接入地址解析、当前模型草稿值、提交尝试状态和设置词表。
 * [OUTPUT]: 提供模型输入字段、地址校验与错误展示状态。字段同时标记提交障碍并关联可读的修正提示。
 * [POS]: ModelDialog 和 MediaModelDialog 共用的接入与容量字段。批量行沿用相同校验。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
import { createContext, useContext, type ChangeEvent, type ReactNode } from 'react'
import { useTranslation } from 'react-i18next'
import { Field, FieldError, FieldLabel } from '@monkeyai/ui/components/field'
import { parseModelBaseUrl } from '@monkeyai/protocol/models'
import { Input } from '@monkeyai/ui/components/input'
import { SecretInput } from '@/shared/ui/SecretInput'

export const ShowModelFieldErrors = createContext(false)

const labels = { url: 'baseUrl', key: 'apiKey', name: 'displayName', upstream: 'model', context: 'contextWindow', output: 'maxOutput' } as const
type ModelField = keyof typeof labels

function fieldIssue(field: ModelField, value: string, required: boolean, video: boolean, max?: number) {
  switch (field) {
    case 'url': {
      const { issue } = parseModelBaseUrl(value, video)
      return issue === 'invalidScheme' ? 'invalidUrl' : issue
    }
    case 'key': return required && !value.trim() ? 'keyRequired' : undefined
    case 'upstream': return value.trim() ? undefined : 'modelRequired'
    case 'name': return value.trim() ? undefined : 'nameRequired'
    default: {
      const tokens = Number(value)
      if (!Number.isSafeInteger(tokens) || tokens <= 0) return 'positiveTokens'
      if (max !== undefined && tokens > max) return 'outputExceedsContext'
    }
  }
}

export function ModelFormField({ field, id = 'model-' + field, value, onChange, required = true, video = false,
  readOnly, max, placeholder, action, children, compact = false }: {
  field: ModelField
  id?: string
  value: string
  onChange: (value: string) => void
  required?: boolean
  video?: boolean
  readOnly?: boolean
  max?: number
  placeholder?: string
  action?: ReactNode
  children?: ReactNode
  compact?: boolean
}) {
  const { t } = useTranslation()
  const attempted = useContext(ShowModelFieldErrors)
  const issue = fieldIssue(field, value, required, video, max)
  const show = Boolean(issue && (attempted || issue === 'outputExceedsContext'))
  const label = t('settings.models.' + labels[field])
  const numeric = field === 'context' || field === 'output'
  const props = {
    id, value, required, readOnly, placeholder,
    onChange: (event: ChangeEvent<HTMLInputElement>) => onChange(event.target.value),
    'aria-label': compact ? label : undefined,
    'aria-invalid': show || undefined,
    'aria-describedby': show ? id + '-error' : undefined,
    'data-model-invalid': issue ? true : undefined,
  }
  const input = field === 'key'
    ? <SecretInput {...props} autoComplete="off" />
    : <Input
        {...props}
        type={numeric ? 'number' : field === 'url' ? 'url' : 'text'}
        min={numeric ? 1 : undefined}
        step={numeric ? 1 : undefined}
        max={max}
        className={compact ? 'h-8' : undefined}
      />
  return (
    <Field data-invalid={show || undefined}>
      {!compact && <FieldLabel htmlFor={id}>{label}{required && !readOnly && !numeric && <span aria-hidden="true">*</span>}</FieldLabel>}
      {action ? <div className="flex gap-2">{input}{action}</div> : input}
      {show && <FieldError id={id + '-error'} className="whitespace-normal">{t('settings.models.' + issue)}</FieldError>}
      {children}
    </Field>
  )
}
