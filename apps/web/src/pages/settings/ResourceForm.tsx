/**
 * [INPUT]: 依赖 React 提交事件、共享字段控件、上游地址解析和设置词表。
 * [OUTPUT]: 提供 ResourceForm、ResourceTextField 和字段错误属性。提交会显示错误并聚焦首个无效控件。
 * [POS]: 资源弹窗与独立授权表单共用的交互。字段决定有效性，表单只检查当前挂载的控件。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
import { createContext, useContext, useEffect, useState, type ComponentProps, type ReactNode } from 'react'
import { flushSync } from 'react-dom'
import { useTranslation } from 'react-i18next'
import { parseModelBaseUrl } from '@monkeyai/protocol/models'
import { Field, FieldDescription, FieldError, FieldLabel } from '@monkeyai/ui/components/field'
import { Input } from '@monkeyai/ui/components/input'

const Submitted = createContext(false)

export function ResourceForm({ validateFields, resetKey, onSubmit, ...props }: ComponentProps<'form'> & { validateFields?: boolean; resetKey?: string }) {
  const [attempted, setAttempted] = useState(false)
  useEffect(() => { setAttempted(false) }, [resetKey])
  return <Submitted.Provider value={attempted}>
    <form {...props} noValidate={validateFields || props.noValidate} onSubmit={event => {
      const first = validateFields && event.currentTarget.querySelector<HTMLElement>('[data-field-invalid]:enabled')
      if (!first) { onSubmit?.(event); return }
      event.preventDefault()
      event.stopPropagation()
      // 先关联错误文案再聚焦，让读屏和弹窗滚动使用更新后的内容。
      flushSync(() => setAttempted(true))
      first.focus()
      first.closest('[data-slot="field"]')?.scrollIntoView?.({ block: 'nearest', inline: 'nearest' })
    }} />
  </Submitted.Provider>
}

export function useResourceFields() {
  const attempted = useContext(Submitted)
  return (id: string, issue?: string, immediate = false) => {
    const show = Boolean(issue && (attempted || immediate))
    return {
      props: { id, 'data-field-invalid': issue ? true : undefined, 'aria-invalid': show || undefined, 'aria-describedby': show ? id + '-error' : undefined },
      error: show && <FieldError id={id + '-error'} className="whitespace-normal">{issue}</FieldError>,
    }
  }
}

/** 连接器与模型使用相同的 HTTP(S) 地址规则，空值交给必填字段提示。 */
export function resourceUrlIssue(value: string) {
  const { issue } = parseModelBaseUrl(value)
  if (issue === 'urlCredentials') return 'settings.models.urlCredentials'
  if (issue && issue !== 'urlRequired') return 'settings.models.invalidUrl'
}

export function ResourceTextField({ id, label, value, issue, hint, immediate, type, ...props }: Omit<ComponentProps<typeof Input>, 'id' | 'value'> & {
  id: string; label: string; value: string; issue?: string; hint?: ReactNode; immediate?: boolean
}) {
  const { t } = useTranslation()
  const field = useResourceFields()
  const urlIssue = type === 'url' && resourceUrlIssue(value)
  const message = !value.trim() ? t('settings.resources.fieldRequired', { field: label }) : urlIssue ? t(urlIssue) : issue
  const error = field(id, message, immediate)
  const hintId = hint ? id + '-hint' : undefined
  return <Field data-invalid={error.props['aria-invalid']}>
    <FieldLabel htmlFor={id}>{label}<span aria-hidden="true">*</span></FieldLabel>
    <Input {...props} {...error.props} aria-describedby={error.props['aria-describedby'] ?? hintId} type={type} value={value} required />
    {error.error || (hint && <FieldDescription id={hintId}>{hint}</FieldDescription>)}
  </Field>
}
