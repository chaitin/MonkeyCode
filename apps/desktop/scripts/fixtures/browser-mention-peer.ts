/** 独立 Electron 主进程；临时用户目录中的真实内置页，测试端只转发生产适配器的枚举和操作。 */
import { app, BrowserWindow } from 'electron'
import { once } from 'node:events'
import { join } from 'node:path'
import { BrowserHost } from '../../src/main/browser-host'
import { EmbeddedBrowser } from '../../src/main/browser/embedded'
import { bindEmbeddedBrowser } from '../../src/main/browser/research'
import { installDesktopPlatform } from '../../src/platform'
import { modernPlatform } from '../../src/platform/modern'

const [profile, url] = process.argv.slice(-2)
app.setPath('userData', profile!)
const ready = app.whenReady().then(async () => {
  app.dock?.hide()
  installDesktopPlatform(modernPlatform)
  const owner = new BrowserWindow({ show: false, webPreferences: { sandbox: true } })
  const host = new BrowserHost({ downloadsDir: () => join(profile!, 'downloads'), notify() {}, reveal() {} })
  app.once('before-quit', () => host.release())
  bindEmbeddedBrowser(host)
  const scope = { accountId: 'test-account', sessionId: 'test-session' }
  await owner.loadURL('about:blank')
  host.navigate(owner, scope, url!, 1)
  const contents = host.contents(owner, scope)
  if (contents.isLoading()) await once(contents, 'did-finish-load')
  return new EmbeddedBrowser()
})
Object.assign(globalThis, { mentionPeer: ready })
