/**
 * [INPUT]: 依赖真实设置与工作台窗口、包内 preload、宿主更新状态和十语清单。
 * [OUTPUT]: 验证窄窗口中的下载进度、安装说明、日志原文以及稍后提醒和安装的 IPC。
 * [POS]: 桌面发行资源的更新回归。测试宿主仅记录请求，更新包和安装器均由状态替身模拟。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
import assert from 'node:assert/strict'
import { ipcMain, type BrowserWindow } from 'electron'
import { DESKTOP_LOCALES } from '@monkeyai/protocol/desktop-locale'
import type { UpdateStatus } from '@monkeyai/host-bridge'

export async function verifyUpdateDialog(settings: BrowserWindow, workspace: BrowserWindow,
  waitFor: (window: BrowserWindow, expression: string) => Promise<void>) {
  const version = '26.929.1'
  const releaseNotes = 'Release notes · 東京 · ملاحظات'
  const calls: string[] = []
  let revision = 0
  const push = (state: UpdateStatus) => workspace.webContents.send('update:state', {
    version, releaseNotes, revision: ++revision, ...state,
  })
  const wait = (expression: string) => waitFor(workspace, expression)
  const run = (expression: string) => workspace.webContents.executeJavaScript(expression)
  const modal = "document.querySelector('.update-dialog[role=dialog]')"
  const buttons = modal + "?.querySelectorAll('button')"
  ipcMain.handle('update:remind', (_event, target) => { assert.equal(target, version); calls.push('remind') })
  ipcMain.handle('update:install', () => { calls.push('install'); push({ state: 'downloaded', installPending: true }) })
  try {
    push({ state: 'downloading', prompt: true, promptId: 1, progress: { percent: 42, transferred: 420, total: 1000, bytesPerSecond: 50 } })
    await wait(modal + "?.querySelector('progress')?.value === 42")
    assert.equal(await run(modal + ".querySelector('progress').getAttribute('aria-valuetext')"),
      await run("new Intl.NumberFormat('ar', { style: 'percent' }).format(0.42)"))
    const downloaded: UpdateStatus = { state: 'downloaded', installOnQuit: false }
    push(downloaded)
    await wait(buttons + '?.length === 2')
    const labels = new Set<string>()
    for (const { value } of DESKTOP_LOCALES) {
      await settings.webContents.executeJavaScript(`document.querySelector('[role=dialog] span[lang="${value}"]').closest('button').click()`)
      await wait(`document.documentElement.lang === '${value}' && ${buttons}?.length === 2`)
      const install = await run(buttons + '[1].textContent.trim()')
      labels.add(install)
      assert.ok(await run(`Array.from(${modal}.querySelectorAll('p')).some(p => p.textContent.includes(${JSON.stringify(install)}))`))
      assert.ok((await run(modal + '.textContent')).includes(releaseNotes))
      assert.ok(await run(`Array.from(${buttons}).every(button => {
        const rect = button.getBoundingClientRect()
        return rect.left >= 0 && rect.right <= innerWidth + 1 && rect.top >= 0 && rect.bottom <= innerHeight + 1
      })`), value + ' 安装动作在窗口可见区域')
    }
    assert.equal(labels.size, DESKTOP_LOCALES.length)
    assert.ok(labels.has('إعادة التشغيل والتثبيت'))
    assert.deepEqual(calls, [])
    await run(buttons + '[0].click()')
    await wait('!' + modal)
    assert.deepEqual(calls, ['remind'])
    push({ ...downloaded, prompt: true, promptId: 2 })
    await wait(buttons + '?.length === 2')
    await run(buttons + '[1].click()')
    await wait(buttons + '?.length === 1 && ' + buttons + '[0].disabled')
    assert.deepEqual(calls, ['remind', 'install'])
  } finally {
    ipcMain.removeHandler('update:remind')
    ipcMain.removeHandler('update:install')
  }
}
