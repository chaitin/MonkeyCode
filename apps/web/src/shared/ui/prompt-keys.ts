/**
 * [INPUT]: 依赖宿主平台类型。
 * [OUTPUT]: 提供 submitOnEnter：多行提示框 Enter 提交所在表单，Shift+Enter 换行，Windows 上 Ctrl+Enter 也换行。
 * [POS]: 画布里各个生成提示框共用的回车规则，和对话输入框保持一致；对话输入框还要让着补全菜单，按键自己处理。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
import type { KeyboardEvent } from 'react'
import { host } from '@/services/host'

// Windows 上习惯 Ctrl+Enter 换行（钉钉、微信、Teams 都是），当成提交就会拿半截提示词去跑一次付费生成
const isWindows = host.platform === 'win32' || (host.platform === 'web' && /Win/.test(navigator.platform))

export function submitOnEnter(event: KeyboardEvent<HTMLTextAreaElement>): void {
  // 输入法候选窗口里的回车是确认候选；Safari 先结束组合再派发回车，只能靠 229 认出来
  if (event.key !== 'Enter' || event.shiftKey || event.nativeEvent.isComposing || event.keyCode === 229) return
  event.preventDefault()
  if (isWindows && event.ctrlKey && !event.altKey && !event.metaKey) insertLineBreak(event.currentTarget)
  else event.currentTarget.form?.requestSubmit()
}

/** 在光标处换行、替换选中的文字；走原生编辑保留撤销历史，受控输入框经 onChange 同步。没有 execCommand 的环境直接改值再补一个 input 事件 */
function insertLineBreak(field: HTMLTextAreaElement): void {
  if (field.ownerDocument.execCommand?.('insertText', false, '\n')) return
  field.setRangeText('\n', field.selectionStart, field.selectionEnd, 'end')
  const view = field.ownerDocument.defaultView
  if (view) field.dispatchEvent(new view.Event('input', { bubbles: true }))
}
