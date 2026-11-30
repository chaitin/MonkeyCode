/**
 * [INPUT]: 依赖 React 提交状态与共享 FieldError。
 * [OUTPUT]: 提供字段错误关联、提交时的首错展开与聚焦及自定义编辑器定位。
 * [POS]: 设置资源、项目、反馈和文档编辑器共用的交互。业务表单决定校验规则。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
import { useEffect, useState } from 'react'
import { flushSync } from 'react-dom'
import { FieldError } from '@monkeyai/ui/components/field'

export function formFields(attempted: boolean) {
  return (id: string, issue?: string, immediate = false) => {
    const show = Boolean(issue && (attempted || immediate))
    return {
      props: { id, 'data-field-invalid': issue ? true : undefined, 'aria-invalid': show || undefined, 'aria-describedby': show ? id + '-error' : undefined },
      error: show && <FieldError id={id + '-error'} className="whitespace-normal">{issue}</FieldError>,
    }
  }
}

export function useFormValidation(resetKey?: string | number) {
  const [attempted, setAttempted] = useState(false)
  useEffect(() => { setAttempted(false) }, [resetKey])

  function reportInvalid(control: () => HTMLElement | null, reveal?: () => void) {
    // 先呈现错误及可编辑视图，再把读屏和键盘焦点移到该字段。
    flushSync(() => { setAttempted(true); reveal?.() })
    const target = control()
    for (let section = target?.closest('details:not([open])'); section; section = section.parentElement?.closest('details:not([open])')) {
      section.setAttribute('open', '')
    }
    target?.focus()
    target?.closest('[data-slot="field"]')?.scrollIntoView?.({ block: 'nearest', inline: 'nearest' })
  }

  function validate(form: HTMLFormElement) {
    const first = form.querySelector<HTMLElement>('[data-field-invalid]:enabled')
    if (!first) return true
    // 自定义校验也通知字段所在的折叠区，在移动焦点前展开。
    reportInvalid(() => first, () => first.dispatchEvent(new window.Event('invalid', { cancelable: true })))
    return false
  }

  return { field: formFields(attempted), validate, reportInvalid }
}
