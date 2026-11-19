/**
 * [INPUT]: 依赖系统默认浏览器登记、无 shell 的进程唤起与调用方的异步范围复核。
 * [OUTPUT]: HTTP(S) 沿用系统协议处理，本地页面显式交给默认网页浏览器，不使用 HTML 文件关联。
 * [POS]: BrowserHost 完成当前页、文件范围和 HTML 类型校验后调用；每次实际唤起前再复核。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
import { execFile, spawn } from 'node:child_process'
import { isAbsolute } from 'node:path'
import { promisify } from 'node:util'
import type { App, Shell } from 'electron'
import { ErrorCode } from '@monkeyai/protocol'

const run = promisify(execFile)
const options = { encoding: 'utf8' as const, timeout: 10_000, windowsHide: true }

export async function openBrowserPage(url: string, assertCurrent: () => Promise<void>, app: Pick<App, 'getApplicationInfoForProtocol'>, shell: Pick<Shell, 'openExternal'>): Promise<void> {
  const protocol = new URL(url).protocol
  if (protocol === 'http:' || protocol === 'https:') {
    await assertCurrent()
    await shell.openExternal(url)
    return
  }
  if (protocol !== 'file:') throw new Error(ErrorCode.invalidBrowserUrl)
  if (process.platform === 'darwin' || process.platform === 'win32') {
    const browser = await app.getApplicationInfoForProtocol('https:')
    if (!isAbsolute(browser.path)) throw new Error(ErrorCode.browserUnavailable)
    await assertCurrent()
    if (process.platform === 'darwin') {
      await run('/usr/bin/open', ['-a', browser.path, url], options)
    } else {
      // 浏览器首次启动可能长期运行；确认进程启动即可，不等待用户关闭浏览器。
      await new Promise<void>((resolve, reject) => {
        const child = spawn(browser.path, [url], { detached: true, stdio: 'ignore', windowsHide: true })
        child.once('error', reject)
        child.once('spawn', () => { child.unref(); resolve() })
      })
    }
    return
  }
  if (process.platform !== 'linux') throw new Error(ErrorCode.browserUnavailable)
  const { stdout } = await run('xdg-settings', ['get', 'default-web-browser'], options)
  const desktop = stdout.trim()
  if (!/^[a-zA-Z0-9][\w.-]*\.desktop$/.test(desktop)) throw new Error(ErrorCode.browserUnavailable)
  await assertCurrent()
  await run('gtk-launch', [desktop, url], options)
}
