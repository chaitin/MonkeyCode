/**
 * [INPUT]: 依赖共享资源表单的错误展示、接入地址解析、模型草稿与设置词表。
 * [OUTPUT]: 提供模型输入字段、地址校验与错误展示状态。字段同时标记提交障碍并关联可读的修正提示。
 * [POS]: ModelDialog 和 MediaModelDialog 共用接入字段。ModelAdvancedSettings 在单个和批量草稿中复用容量字段与校验。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
import { type ChangeEvent, type ReactNode } from 'react'
import { useTranslation } from 'react-i18next'
import { parseModelBaseUrl } from '@monkeyai/protocol/models'
import { Field, FieldLabel } from '@monkeyai/ui/components/field'
import { Input } from '@monkeyai/ui/components/input'
import { SecretInput } from '@/shared/ui/SecretInput'
import { useResourceFields } from '../ResourceForm'

const labels = { url: 'baseUrl', key: 'apiKey', name: 'displayName', upstream: 'model', context: 'contextWindow', output: 'maxOutput' } as const
type ModelField = keyof typeof labels

function fieldIssue(field: ModelField, value: string, required: boolean, video: boolean, max?: number) {
  switch (field) {
    case 'url': {
      if (!required && !value.trim()) return undefined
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
  readOnly, max, placeholder, action, children }: {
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
}) {
  const { t } = useTranslation()
  const fieldState = useResourceFields()
  const issue = fieldIssue(field, value, required, video, max)
  const state = fieldState(id, issue ? t('settings.models.' + issue) : undefined, issue === 'outputExceedsContext')
  const label = t('settings.models.' + labels[field])
  const numeric = field === 'context' || field === 'output'
  const props = {
    ...state.props, value, required, readOnly, placeholder,
    onChange: (event: ChangeEvent<HTMLInputElement>) => onChange(event.target.value),
  }
  const input = field === 'key'
    ? <SecretInput {...props} autoComplete="off" />
    : <Input
        {...props}
        dir={field === 'url' || field === 'upstream' ? 'ltr' : undefined}
        type={numeric ? 'number' : field === 'url' ? 'url' : 'text'}
        min={numeric ? 1 : undefined}
        step={numeric ? 1 : undefined}
        max={max}
      />
  return (
    <Field data-invalid={state.props['aria-invalid']}>
      <FieldLabel htmlFor={id}>{label}{required && !readOnly && !numeric && <span aria-hidden="true">*</span>}</FieldLabel>
      {action ? <div className={field === 'key' ? 'flex flex-col gap-2 sm:flex-row' : 'flex gap-2'}>{input}{action}</div> : input}
      {state.error}
      {children}
    </Field>
  )
}
