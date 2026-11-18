/**
 * [INPUT]: 真实 Electron、内置宿主和 CDP 执行器，以及本测试创建的工作/临时/越界目录。
 * [OUTPUT]: 验证文件文档、CSS/脚本/图片/iframe、工具快照与导航，并阻断越界资源和符号链接。
 * [POS]: --local-files 冒烟夹具；使用临时 profile，不连接用户账号。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
import assert from 'node:assert/strict'
import { once } from 'node:events'
import { mkdtempSync, mkdirSync, writeFileSync, symlinkSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'
import { app, BrowserWindow } from 'electron'
import { BrowserHost } from '../../src/main/browser-host'
import { bindEmbeddedBrowser, BrowserResearch } from '../../src/main/browser/research'
import { EmbeddedBrowser } from '../../src/main/browser/embedded'
import { installDesktopPlatform } from '../../src/platform'
import { modernPlatform } from '../../src/platform/modern'
import type { BrowserSnapshot, BrowserToolArguments, BrowserToolName } from '@monkeyai/protocol/browser'

app.setPath('userData', process.argv[2])
void app.whenReady().then(async () => {
  app.dock?.hide()
  installDesktopPlatform(modernPlatform)
  const legacy = process.versions.electron.startsWith('22.')
  const root = mkdtempSync(join(process.cwd(), '.browser-local-smoke-'))
  const temporary = mkdtempSync(join(process.platform === 'win32' ? tmpdir() : '/tmp', 'monkeyai-local-smoke-'))
  const workspace = join(root, 'work'), outside = join(root, 'work-other')
  mkdirSync(workspace); mkdirSync(outside)
  const fileUrl = (file: string) => pathToFileURL(file).href
  writeFileSync(join(workspace, 'style.css'), 'h1{color:rgb(12, 34, 56)}')
  writeFileSync(join(workspace, 'script.js'), 'document.body.dataset.loaded="yes"')
  writeFileSync(join(workspace, 'frame.html'), '<h2>授权子页面</h2>')
  writeFileSync(join(outside, 'secret.js'), 'document.body.dataset.secret="leaked"')
  writeFileSync(join(outside, 'secret.html'), '<h2>越界秘密</h2>')
  const image = '<svg xmlns="http://www.w3.org/2000/svg" width="20" height="20"><rect width="20" height="20" fill="red"/></svg>'
  writeFileSync(join(workspace, 'image.svg'), image)
  writeFileSync(join(outside, 'secret.svg'), image)
  symlinkSync(join(outside, 'secret.js'), join(workspace, 'escape.js'))
  symlinkSync(join(outside, 'secret.html'), join(temporary, 'escape.html'))
  const page = join(workspace, '中文 page.html'), temp = join(temporary, 'preview.html')
  writeFileSync(page, `<!doctype html><meta charset="utf-8"><title>本地文件预览</title>
    <link rel="stylesheet" href="style.css"><h1>授权页面</h1><button onclick="this.textContent='已点击'">点击测试</button>
    <img id="allowed" src="image.svg"><img id="blocked" src="${fileUrl(join(outside, 'secret.svg'))}">
    <iframe src="frame.html"></iframe><iframe src="${fileUrl(join(outside, 'secret.html'))}"></iframe>
    <script src="script.js"></script><script src="${fileUrl(join(outside, 'secret.js'))}"></script><script src="escape.js"></script>`)
  writeFileSync(temp, '<meta charset="utf-8"><h1>临时文件预览</h1>')
  const owner = new BrowserWindow({ show: false, width: 1000, height: 800, webPreferences: { sandbox: true, contextIsolation: true } })
  const scope = { accountId: 'test-account', sessionId: 'test-session' }
  const host = new BrowserHost({ workspace: async value => value.sessionId === scope.sessionId ? workspace : outside })
  bindEmbeddedBrowser(host)
  const embedded = new EmbeddedBrowser()
  try {
    await owner.loadURL('data:text/html,<input>')
    const contents = host.contents(owner, scope)
    const loaded = once(contents, 'did-finish-load')
    host.navigate(owner, scope, fileUrl(page) + '?v=1#preview')
    await loaded
    assert.deepEqual(await contents.executeJavaScript(`[
      document.body.dataset.loaded, document.body.dataset.secret ?? null,
      getComputedStyle(document.querySelector('h1')).color,
      document.getElementById('allowed').naturalWidth, document.getElementById('blocked').naturalWidth
    ]`), ['yes', null, 'rgb(12, 34, 56)', 20, 0])
    const tabs = await embedded.list(scope)
    assert.equal(tabs.length, 1)
    const grant = { id: 'local-grant', tabId: contents.id, revision: 1, expiresAt: 0 }
    await embedded.request(scope, { kind: 'grant', grant })
    let sequence = 0
    const call = (tool: BrowserToolName, args: BrowserToolArguments = {}) => embedded.request(scope, {
      kind: 'execute', grantId: grant.id, revision: 1, operationId: 'local-' + ++sequence,
      tool, args, deadline: Date.now() + 15_000,
    })
    const snapshot = (await call('browser_snapshot')).data as BrowserSnapshot
    assert.ok(snapshot.nodes.some(node => node.name === '授权页面'))
    assert.ok(!JSON.stringify(snapshot).includes('越界秘密'))
    // 与现有兼容版烟测一致，旧内核只验文件与 CDP 读取，不混入离屏视图的布局/合成差异。
    if (!legacy) {
      const button = snapshot.nodes.find(node => node.role === 'button' && node.name === '点击测试')!
      await call('browser_click', { snapshotId: snapshot.snapshotId, ref: button.ref })
      assert.equal(await contents.executeJavaScript('document.querySelector("button").textContent'), '已点击')
      assert.ok((await call('browser_screenshot')).image?.data)
    }
    const frames = (await call('browser_frames')).data as { url: string; allowed: boolean }[]
    assert.ok(frames.some(frame => frame.url.endsWith('/frame.html') && frame.allowed))
    await call('browser_navigate', { url: fileUrl(temp) })
    assert.ok(JSON.stringify((await call('browser_read')).data).includes('临时文件预览'))
    await call('browser_navigate', { url: fileUrl(page) })
    await assert.rejects(call('browser_navigate', { url: fileUrl(join(outside, 'secret.html')) }))
    const failed = once(contents, 'did-fail-load')
    host.navigate(owner, scope, fileUrl(join(temporary, 'escape.html')))
    const [, code] = await failed
    assert.ok(code < 0, '越界符号链接必须加载失败，不依赖内核对文件错误的具体编号')
    const research = new BrowserResearch(() => owner)
    const preview = await research.open(scope, fileUrl(temp), new AbortController().signal)
    assert.ok(preview.text.includes('临时文件预览'))
    writeFileSync(join(process.argv[2], 'local-files-passed'), 'ok')
    console.log('本地预览验收通过：工作目录、/tmp、子资源、快照、导航和读取；越界文件与符号链接均被拦截' + (legacy ? '；旧内核不覆盖离屏点击和截图' : '；点击和截图通过'))
  } finally {
    host.release()
    owner.destroy()
    rmSync(root, { recursive: true, force: true })
    rmSync(temporary, { recursive: true, force: true })
  }
}).then(() => app.exit(0), error => { console.error(error); app.exit(1) })
