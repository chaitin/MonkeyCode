/** 真实共享调色盘的测试操作；颜色面板可能通过 portal 挂在 body 或顶层属性面板里。 */
import { act } from 'react'
import assert from 'node:assert/strict'

export async function openColorField(container: ParentNode, label: string): Promise<HTMLInputElement> {
  const trigger = container.querySelector<HTMLButtonElement>(`button[data-color-picker-trigger][aria-label="${label}"]`)
  assert.ok(trigger, `缺少颜色入口：${label}`)
  if (trigger.getAttribute('aria-expanded') !== 'true') await act(async () => trigger.click())
  const panel = [...document.querySelectorAll<HTMLElement>('.color-field-panel')].find(item => !item.inert && item.getAttribute('aria-label') === label)
  assert.ok(panel, `缺少调色盘：${label}`)
  const input = panel.querySelector<HTMLInputElement>('input[type="text"]')
  assert.ok(input)
  return input
}

export async function setColorField(container: ParentNode, label: string, value: string) {
  const input = await openColorField(container, label)
  await act(async () => {
    input.focus()
    Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, 'value')!.set!.call(input, value)
    input.dispatchEvent(new window.Event('input', { bubbles: true }))
  })
  await act(async () => input.blur())
  await act(async () => container.querySelector<HTMLButtonElement>(`button[data-color-picker-trigger][aria-label="${label}"]`)!.click())
}
