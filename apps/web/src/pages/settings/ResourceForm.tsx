/**
 * [INPUT]: 依赖共享表单校验、字段控件、上游地址解析和设置词表。
 * [OUTPUT]: 提供 ResourceForm、必填单行字段与可指定必填状态的多行字段。提交会显示错误并聚焦首个无效控件。
 * [POS]: 资源弹窗与独立授权表单共用的交互。字段决定有效性，表单只检查当前挂载的控件。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
import { createContext, useContext, type ComponentProps, type ReactNode } from 'react'
import { formFields, useFormValidation } from '@/shared/ui/useFormValidation'
import { useTranslation } from 'react-i18next'
import { parseModelBaseUrl } from '@monkeyai/protocol/models'
import { Field, FieldDescription, FieldLabel } from '@monkeyai/ui/components/field'
import { Input } from '@monkeyai/ui/components/input'
import { Textarea } from '@monkeyai/ui/components/textarea'

const ResourceFields = createContext(formFields(false))

export function ResourceForm({ validateFields, resetKey, onSubmit, ...props }: ComponentProps<'form'> & { validateFields?: boolean; resetKey?: string }) {
  const { field, validate } = useFormValidation(resetKey)
  return <ResourceFields.Provider value={field}>
    <form {...props} noValidate={validateFields || props.noValidate} onSubmit={event => {
      if (validateFields && !validate(event.currentTarget)) {
        event.preventDefault()
        event.stopPropagation()
        return
      }
      onSubmit?.(event)
    }} />
  </ResourceFields.Provider>
}

export function useResourceFields() {
  return useContext(ResourceFields)
}

/** 连接器与模型使用相同的 HTTP(S) 地址规则，空值交给必填字段提示。 */
export function resourceUrlIssue(value: string) {
  const { issue } = parseModelBaseUrl(value)
  if (issue === 'urlCredentials') return 'settings.models.urlCredentials'
  if (issue && issue !== 'urlRequired') return 'settings.models.invalidUrl'
}

export function ResourceTextField({ id, label, value, issue, hint, immediate, type, required = true, ...props }: Omit<ComponentProps<typeof Input>, 'id' | 'value'> & {
  id: string; label: string; value: string; issue?: string; hint?: ReactNode; immediate?: boolean
}) {
  const { t } = useTranslation()
  const field = useResourceFields()
  const urlIssue = type === 'url' && resourceUrlIssue(value)
  const message = required && !value.trim() ? t('settings.resources.fieldRequired', { field: label }) : urlIssue ? t(urlIssue) : issue
  const error = field(id, message, immediate)
  const hintId = hint ? id + '-hint' : undefined
  return <Field data-invalid={error.props['aria-invalid']}>
    <FieldLabel htmlFor={id}>{label}{required && <span aria-hidden="true">*</span>}</FieldLabel>
    <Input {...props} {...error.props} aria-describedby={error.props['aria-describedby'] ?? hintId} type={type} value={value} required={required} />
    {error.error || (hint && <FieldDescription id={hintId}>{hint}</FieldDescription>)}
  </Field>
}

export function ResourceTextareaField({ id, label, value, fieldClassName, required = true, ...props }: Omit<ComponentProps<typeof Textarea>, 'id' | 'value'> & {
  id: string; label: string; value: string; fieldClassName?: string
}) {
  const { t } = useTranslation()
  const field = useResourceFields()
  // 服务端也把 U+0085（换行符）视为空白。
  const state = field(id, required && !/[^\s\u0085]/u.test(value) ? t('settings.resources.fieldRequired', { field: label }) : undefined)
  return <Field className={fieldClassName} data-invalid={state.props['aria-invalid']}>
    <FieldLabel htmlFor={id}>{label}{required && <span aria-hidden="true">*</span>}</FieldLabel>
    <Textarea {...props} {...state.props} value={value} required={required} />
    {state.error}
  </Field>
}
