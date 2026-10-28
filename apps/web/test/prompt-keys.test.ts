/**
 * [INPUT]: 依赖共享回车规则与 DOM 替身。
 * [OUTPUT]: 验证画布提示框的回车：Enter 提交、Shift+Enter 不提交，Windows（含浏览器）Ctrl+Enter 在光标处换行或替换选区，macOS 与 Linux 的 Ctrl+Enter 照常提交，输入法里的回车不算。
 * [POS]: 宿主与界面边界的行为回归；宿主平台由测试替身注入。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { createRequire } from 'node:module'
import * as React from 'react'
import { createMarkdownDom } from './helpers/markdown-dom.ts'
import { createSourceLoader } from './helpers/load-source.ts'
import { UI_TEST_TIMEOUT } from './helpers/timeouts.ts'

test('canvas prompt boxes submit on Enter and take Ctrl+Enter as a newline only on Windows', { timeout: UI_TEST_TIMEOUT }, async t => {
  const dom = createMarkdownDom()
  const require = createRequire(import.meta.url)
  const { createRoot } = await import('react-dom/client')
  t.after(() => dom.close())

  // 平台在模块加载时读一次，每个平台各装一份；受控输入框和画布里的一样经 onChange 回写
  const mount = async (platform: string, browserPlatform = '') => {
    Object.defineProperty(window.navigator, 'platform', { value: browserPlatform, configurable: true })
    const { load, source } = createSourceLoader({ react: React, 'react/jsx-runtime': require('react/jsx-runtime'), '@/services/host': { host: { platform } } })
    const { submitOnEnter } = load(source('shared/ui/prompt-keys.ts'))
    const submits: string[] = []
    function Prompt() {
      const [value, setValue] = React.useState('ab')
      return React.createElement('form', { onSubmit: (event: any) => { event.preventDefault(); submits.push(value) } },
        React.createElement('textarea', { value, onChange: (event: any) => setValue(event.target.value), onKeyDown: submitOnEnter }))
    }
    const container = document.createElement('div')
    document.body.append(container)
    const root = createRoot(container)
    await React.act(async () => root.render(React.createElement(Prompt)))
    const field = container.querySelector('textarea')!
    const press = async (init: KeyboardEventInit & { keyCode?: number } = {}) => {
      const event = new window.KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true, ...init })
      await React.act(async () => { field.dispatchEvent(event) })
      return event.defaultPrevented
    }
    const unmount = async () => { await React.act(async () => root.unmount()); container.remove() }
    return { field, submits, press, unmount }
  }

  const mac = await mount('darwin')
  assert.equal(await mac.press({ shiftKey: true }), false, 'Shift+Enter is left to the textarea')
  assert.equal(await mac.press({ isComposing: true }), false, 'Enter inside an IME candidate window confirms the candidate')
  assert.equal(await mac.press({ keyCode: 229 }), false, 'so does the Enter Safari sends right after composition ends')
  assert.deepEqual(mac.submits, [])
  assert.equal(await mac.press({ ctrlKey: true }), true)
  assert.equal(await mac.press(), true)
  assert.deepEqual(mac.submits, ['ab', 'ab'], 'Enter and Ctrl+Enter both submit on macOS')
  await mac.unmount()

  for (const [platform, browserPlatform] of [['win32', ''], ['web', 'Win32']]) {
    const windows = await mount(platform, browserPlatform)
    windows.field.setSelectionRange(2, 2)
    assert.equal(await windows.press({ ctrlKey: true }), true)
    assert.equal(windows.field.value, 'ab\n', 'Ctrl+Enter inserts a newline at the caret')
    windows.field.setSelectionRange(0, 1)
    await windows.press({ ctrlKey: true })
    assert.equal(windows.field.value, '\nb\n', 'and replaces the selection')
    assert.deepEqual(windows.submits, [], 'without submitting a half-written prompt')
    await windows.press()
    assert.deepEqual(windows.submits, ['\nb\n'], 'plain Enter still submits what was typed')
    await windows.unmount()
  }

  const linux = await mount('linux')
  await linux.press({ ctrlKey: true })
  assert.deepEqual(linux.submits, ['ab'], 'Linux keeps Ctrl+Enter as submit')
  await linux.unmount()
})
