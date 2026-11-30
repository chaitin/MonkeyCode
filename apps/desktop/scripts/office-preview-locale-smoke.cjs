/**
 * [INPUT]: 以 Electron 执行，读取随包 Office 服务、仓库内的 DOCX、XLSX 和 PDF。可用命令行参数补测 PPTX。
 * [OUTPUT]: 核对十语热切换后的 PDF 选区、页码和工作簿单元格，检查损坏文件的恢复入口。
 * [POS]: 桌面原生内核与真实转换服务的联合冒烟，隔离临时资料并在结束后释放会话。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
const assert = require('node:assert/strict')
const { spawn } = require('node:child_process')
const { randomUUID } = require('node:crypto')
const { mkdtempSync, readFileSync, rmSync } = require('node:fs')
const http = require('node:http')
const { tmpdir } = require('node:os')
const { basename, join, resolve } = require('node:path')
const { createInterface } = require('node:readline')
const { setTimeout: delay } = require('node:timers/promises')
const { app, BrowserWindow } = require('electron')

const repository = resolve(__dirname, '../../..')
const fixtures = join(repository, 'vendor/docserver/office-preview-server/tests/fixtures')
const platform = { darwin: 'mac', win32: 'win' }[process.platform] ?? process.platform
const binary = process.env.MONKEYAI_TEST_OFFICE_BINARY || resolve(__dirname,
  '../resources/bin', platform + '-' + process.arch, process.platform === 'win32' ? 'office-preview-server.exe' : 'office-preview-server')
const profile = mkdtempSync(join(tmpdir(), 'monkeyai-office-locale-'))
const languages = ['zh-CN', 'en-US', 'zh-TW', 'ko-KR', 'es-419', 'fr-FR', 'de-DE', 'ru-RU', 'ar', 'ja-JP']
const token = randomUUID()
app.setPath('userData', profile)
let server

async function service() {
  server = spawn(binary, [token], { env: { ...process.env, PREVIEW_PORT: '0', DISABLE_REMOTE_FONTS: '1' }, stdio: ['ignore', 'pipe', 'inherit'] })
  const lines = createInterface({ input: server.stdout })
  try {
    return await new Promise((ok, fail) => {
      server.once('error', fail)
      server.once('exit', code => fail(new Error('Office 服务退出 ' + code)))
      lines.on('line', line => {
        if (!line.startsWith('{')) return
        const event = JSON.parse(line)
        if (event.event === 'ready') ok('http://127.0.0.1:' + event.port)
      })
    })
  } finally { lines.close(); server.stdout.resume() }
}

function request(method, url, bytes, name) {
  return new Promise((ok, fail) => {
    const headers = bytes ? { 'x-filename': encodeURIComponent(name), 'content-length': bytes.length } : {}
    const req = http.request(url, { method, headers }, res => {
      res.resume()
      res.on('end', () => ok(res.statusCode))
    })
    req.on('error', fail)
    req.end(bytes)
  })
}
async function waitFor(frame, script, hint) {
  const deadline = Date.now() + 30000
  while (Date.now() < deadline) {
    if (await frame.executeJavaScript(script)) return
    await delay(40)
  }
  throw new Error('等待预览超时 · ' + hint)
}

async function inspect(base, window, name, bytes) {
  const url = base + '/p/' + randomUUID().replace(/-/g, '') + '?t=' + token
  const contents = window.webContents
  const evaluate = script => contents.executeJavaScript(script)
  const change = tag => evaluate("window.dispatchEvent(new CustomEvent('monkeyai:preview-locale', { detail: " + JSON.stringify(tag) + ' }))')
  const broken = name === 'broken.docx'
  const workbook = name.endsWith('.xlsx')
  try {
    assert.equal(await request('POST', url, bytes, name), 202)
    await window.loadURL(url + '#ja-JP')
    assert.equal(await evaluate('document.title'), 'ドキュメントのプレビュー')
    if (broken) {
      await waitFor(contents, "!document.querySelector('#retry').hidden", name)
      await change('fr-FR')
      assert.equal(await evaluate("document.querySelector('#retry').textContent"), 'Recharger l’aperçu')
      assert.ok(await evaluate("document.querySelector('#diagnostic').textContent.length > 0"))
      await evaluate("document.querySelector('#retry').click()")
      await waitFor(contents, "document.documentElement.lang === 'fr-FR' && !document.querySelector('#retry').hidden", name)
      return
    }
    await waitFor(contents, "document.getElementById('status').style.display === 'none'", name)
    let sheet, snapshot, value
    if (workbook) {
      const deadline = Date.now() + 30000
      while (!contents.mainFrame.frames.some(frame => frame.url.includes('/doc?')) && Date.now() < deadline) await delay(40)
      sheet = contents.mainFrame.frames.find(frame => frame.url.includes('/doc?'))
      assert.ok(sheet)
      await waitFor(sheet, "document.querySelector('#address').lang === 'ja-JP'", '工作簿初始语言')
      await sheet.executeJavaScript("document.querySelectorAll('#tabs button')[1].click(); document.querySelector('.sheet.active td').dispatchEvent(new MouseEvent('mousedown', {bubbles:true})); document.dispatchEvent(new MouseEvent('mouseup', {bubbles:true}))")
      value = "() => [document.querySelector('#tabs button.active').textContent, document.querySelector('#address').value, document.querySelector('#value').value, document.querySelectorAll('.sheet.active td.selected').length]"
      snapshot = await sheet.executeJavaScript('(' + value + ')()')
      assert.equal(snapshot[0], 'Other')
      assert.ok(snapshot[1] && snapshot[3] > 0)
    } else {
      await evaluate("document.getElementById('zoom-in').click()")
      await waitFor(contents, "document.getElementById('zoom-label').textContent === '125%'", name + ' 缩放')
      await evaluate("document.getElementById('page-next').click()")
      const multipage = await evaluate("document.getElementById('pdf-pages').hasAttribute('data-multipage')")
      if (multipage) await waitFor(contents, `(() => {
        const pane = document.getElementById('pdf-pages');
        return Math.abs(pane.children[1].getBoundingClientRect().top - pane.getBoundingClientRect().top) <= 1
          && document.querySelectorAll('.pdf-thumb')[1].hasAttribute('aria-current');
      })()`, name + ' 第二页')
      // 真实文字层的选区与 canvas 节点均须跨语言存活。
      await evaluate(`{
        const index = Math.min(1, document.querySelectorAll('.pdf-page').length - 1);
        const page = document.querySelectorAll('.pdf-page')[index];
        window.savedCanvas = page.querySelector('canvas');
        const span = [...page.querySelectorAll('.textLayer span')].find(s => s.textContent.trim());
        if (span) { const range = document.createRange(); range.selectNodeContents(span); const selection = getSelection(); selection.removeAllRanges(); selection.addRange(range); }
      }`)
      value = "() => [document.getElementById('pdf-pages').scrollTop, [...document.querySelectorAll('.pdf-thumb')].findIndex(el => el.hasAttribute('aria-current')), getSelection().toString(), window.savedCanvas.isConnected]"
      snapshot = await evaluate('(' + value + ')()')
      if (multipage) assert.equal(snapshot[1], 1)
      if (name.endsWith('.pdf')) assert.ok(snapshot[2].length > 0)
    }
    const transfers = []
    contents.session.webRequest.onBeforeRequest({ urls: [base + '/*'] }, (d, done) => { transfers.push(d.method); done({}) })
    try {
      for (const tag of languages) {
        await change(tag)
        assert.equal(await evaluate('document.documentElement.dir'), tag === 'ar' ? 'rtl' : 'ltr')
        assert.equal(await evaluate('document.documentElement.lang'), tag)
        if (workbook) {
          await waitFor(sheet, 'document.getElementById("address").lang === ' + JSON.stringify(tag), tag)
          assert.deepEqual(await sheet.executeJavaScript('(' + value + ')()'), snapshot)
          assert.ok(await sheet.executeJavaScript("document.getElementById('value').getAttribute('aria-label')"))
        } else {
          const after = await evaluate('(' + value + ')()')
          assert.ok(Math.abs(after[0] - snapshot[0]) <= 1, name + ' ' + tag + ' 阅读位置')
          assert.deepEqual(after.slice(1), snapshot.slice(1), name + ' ' + tag + ' 页码与文字选区')
          assert.equal(await evaluate("document.getElementById('zoom-label').textContent === new Intl.NumberFormat(document.documentElement.lang, { style:'percent' }).format(1.25)"), true)
        }
      }
      assert.deepEqual(transfers, [])
    } finally { contents.session.webRequest.onBeforeRequest(null) }
  } finally { await request('DELETE', url) }
}

async function run() {
  const base = await service()
  const window = new BrowserWindow({ show: false, width: 440, height: 690, webPreferences: { sandbox: true, contextIsolation: true, backgroundThrottling: false } })
  try {
    const files = [join(fixtures, 'minimal.docx'), join(fixtures, 'workbook-selection.xlsx'), join(repository, 'apps/web/public/licenses/misans-font-license.pdf'), ...process.argv.slice(2).filter(arg => arg.endsWith('.pptx'))]
    for (const file of files) {
      await inspect(base, window, basename(file), readFileSync(file))
      console.log('通过', basename(file), '十语')
    }
    await inspect(base, window, 'broken.docx', Buffer.from('invalid'))
    console.log('通过', '损坏文件与重新加载', process.versions.electron)
  } finally { window.destroy() }
}
app.on('window-all-closed', () => {})
const timeout = setTimeout(() => { console.error('Office 联合冒烟超时'); finish(1) }, 150000)
function finish(code) {
  clearTimeout(timeout)
  server?.kill()
  rmSync(profile, { recursive: true, force: true, maxRetries: 3 })
  app.exit(code)
}
app.whenReady().then(run).then(() => finish(0), error => { console.error(error); finish(1) })
