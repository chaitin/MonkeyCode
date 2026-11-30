/**
 * [INPUT]: 依赖安装包的设置窗口、已登录工作台、宿主截图回执和隔离的反馈请求记录。
 * [OUTPUT]: 提供 verifyFeedbackDraft，核对十语切换时的附件、错误、草稿和重试参数。
 * [POS]: 两代 Electron 共用的反馈表单回归。提交只进入测试宿主，图片取自测试窗口。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
import assert from 'node:assert/strict'
import type { BrowserWindow } from 'electron'
import { DESKTOP_LOCALES } from '@monkeyai/protocol/desktop-locale'
import type { FeedbackSubmitRequest } from '@monkeyai/protocol'

export async function verifyFeedbackDraft(
  settings: BrowserWindow, workspace: BrowserWindow,
  waitFor: (win: BrowserWindow, expression: string) => Promise<void>, requests: FeedbackSubmitRequest[],
) {
  const run = (expression: string) => workspace.webContents.executeJavaScript(expression)
  const wait = (expression: string) => waitFor(workspace, expression)
  const field = "document.querySelector('#feedback-content')"
  const form = field + "?.closest('form')"
  const alerts = form + "?.querySelector('[role=alert]')"
  const menu = "document.querySelector('.sidebar-user-button')"
  await wait(menu)
  await run(menu + '.click()')
  const entry = "Array.from(document.querySelectorAll('[role=menuitem]')).find(el => el.textContent.trim() === 'الملاحظات')"
  await wait(entry)
  await run(entry + '.click()')
  await wait(form + "?.querySelector('li img')")
  assert.equal(requests.length, 0, '打开反馈只截屏，不提交')
  const message = 'مسودة · 下書き · 🖼️'
  await run(field + '.focus()')
  await workspace.webContents.insertText(message)
  await run(form + ".querySelector('li button:last-child').click()")
  const send = form + "?.querySelector('button[type=submit]')"
  await run(send + '.click()')
  await wait(alerts + '?.textContent')
  workspace.setContentSize(390, 650)
  await wait('window.innerWidth <= 390')
  const errors = new Set<string>()
  for (const { value } of DESKTOP_LOCALES) {
    await settings.webContents.executeJavaScript(`document.querySelector('[role=dialog] span[lang="${value}"]').closest('button').click()`)
    await wait(`document.documentElement.lang === '${value}' && ${alerts}?.textContent`)
    errors.add(await run(alerts + '.textContent'))
    const overflow = await run(`(() => { const dialog = ${field}.closest('[role=dialog]'); return dialog.scrollWidth - dialog.clientWidth })()`)
    assert.ok(overflow <= 1, value + ' 反馈窗口应可在窄屏内阅读')
    assert.deepEqual(await run(`[${field}.value, ${form}.querySelectorAll('li img').length]`), [message, 0])
    assert.equal(requests.length, 1, '换语不提交也不恢复已移除的截图')
  }
  assert.equal(errors.size, DESKTOP_LOCALES.length)
  assert.ok(errors.has('This submission couldn’t be completed yet. Try again shortly.'))
  await run(send + '.click()')
  await wait('!' + field)
  assert.equal(requests.length, 2)
  assert.equal(requests[0]!.content, message)
  assert.ok(requests[0]!.idempotencyKey)
  assert.equal(requests[0]!.images, undefined)
  assert.deepEqual(requests[1], requests[0])
}
