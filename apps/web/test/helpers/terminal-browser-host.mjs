/**
 * [INPUT]: 依赖 Playwright、隔离 Electron、实际工作台与两版平台适配。
 * [OUTPUT]: 提供两端页面、工作台弹出/收回及资源关闭接口。
 * [POS]: 终端界面验收的原生宿主边界；保留真实页面、传输与移动生命周期。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
import { createRequire } from 'node:module'
import { existsSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { electronEnvironment } from '../../../desktop/scripts/electron-environment.mjs'

const require = createRequire(import.meta.url), { chromium, _electron } = require('playwright')
export async function terminalBrowserHost(directory, executable, legacy = false) {
  if (!executable) {
    const executablePath = [process.env.MONKEYAI_TEST_CHROME, chromium.executablePath(), '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome', '/usr/bin/google-chrome', '/usr/bin/chromium'].find(path => path && existsSync(path))
    if (!executablePath) throw new Error('Install Playwright Chromium or set MONKEYAI_TEST_CHROME')
    return chromium.launch({ executablePath, headless: true })
  }
  const main = join(directory, 'electron-main.cjs')
  const source = path => JSON.stringify(fileURLToPath(new URL(path, import.meta.url)))
  const entry = join(directory, 'electron-entry.ts')
  writeFileSync(entry, `
${legacy ? `import ${source('../../../desktop-win7/src/compat/install.ts')};import ${source('../../../desktop-win7/src/adapters/install.ts')};` : `import {installDesktopPlatform} from ${source('../../../desktop/src/platform/index.ts')};import {modernPlatform} from ${source('../../../desktop/src/platform/modern.ts')};installDesktopPlatform(modernPlatform);`}
import {DeviceWorkbench} from ${source('../../../desktop/src/main/device-workbench.ts')};
import {app,BrowserWindow} from 'electron';
app.setPath('userData',${JSON.stringify(join(directory, 'electron-profile'))});
app.whenReady().then(()=>app.dock?.hide());
app.on('window-all-closed',()=>{});
const pages = new Map();
globalThis.terminalWorkbenches = {
  create(viewport) {
    const window = new BrowserWindow({show:false,useContentSize:true,width:viewport.width,height:viewport.height,webPreferences:{sandbox:true,contextIsolation:true,nodeIntegration:false}});
    const workbench = new DeviceWorkbench(window,{sandbox:true,contextIsolation:true,nodeIntegration:false,backgroundThrottling:false},page=>page.setVisible(true),'Terminal probe');
    const id=workbench.webContents.id;
    pages.set(id,{workbench,window,popup:null,viewport});
    workbench.setVisible(true);window.showInactive();
    const url='about:blank#terminal-probe-'+id;
    void workbench.webContents.loadURL(url);
    return {id,url};
  },
  move(id, detached) {
    const record=pages.get(id),before=record.workbench.webContents.mainFrame.routingId;
    if(detached){
      record.popup=new BrowserWindow({show:false,useContentSize:true,width:record.viewport.width,height:record.viewport.height,webPreferences:{sandbox:true,contextIsolation:true,nodeIntegration:false}});
      record.workbench.move(record.popup);record.popup.showInactive();
    }else{
      record.workbench.move(record.window);record.window.showInactive();record.popup.destroy();record.popup=null;
    }
    return {before,after:record.workbench.webContents.mainFrame.routingId};
  },
  close(id) {
    const record=pages.get(id);
    if(!record)return;
    record.workbench.dispose();
    if(record.popup&&!record.popup.isDestroyed())record.popup.destroy();
    if(!record.window.isDestroyed())record.window.destroy();
    pages.delete(id);
  }
};
`)
  const { build } = createRequire(new URL('../../../desktop-win7/package.json', import.meta.url))('esbuild')
  await build({ entryPoints: [entry], outfile: main, bundle: true, platform: 'node', format: 'cjs', target: legacy ? 'node16.17' : 'node22', external: ['electron'], logLevel: 'warning' })
  const app = await _electron.launch({ executablePath: executable, args: [main], env: electronEnvironment() })
  // 在 Go 探针的总期限之前回收本测试的 Electron，避免失败时遗留原生窗口。
  const child = app.process()
  const kill = () => { if (child.exitCode === null) child.kill('SIGKILL') }
  const deadline = setTimeout(kill, 45_000)
  process.once('exit', kill)
  const contexts = []
  const identifiers = new Map()
  return {
    version: () => app.evaluate(() => process.versions.chrome),
    contexts: () => contexts,
    async close() {
      try { await app.close() }
      finally { clearTimeout(deadline); process.off('exit', kill); kill() }
    },
    move: (page, detached) => app.evaluate((_electron, { id, detached }) => globalThis.terminalWorkbenches.move(id, detached), { id: identifiers.get(page), detached }),
    async newContext({ viewport }) {
      const pages = []
      const context = {
        pages: () => pages.filter(page => !page.isClosed()),
        async close() { for (const page of context.pages()) await page.close() },
        async newPage() {
          const created = await app.evaluate((_electron, viewport) => globalThis.terminalWorkbenches.create(viewport), viewport)
          const deadline = Date.now() + 10_000
          let page
          while (!(page = app.context().pages().find(candidate => candidate.url() === created.url))) {
            if (Date.now() > deadline) throw new Error('Native workbench page did not appear')
            await new Promise(resolve => setTimeout(resolve, 25))
          }
          identifiers.set(page, created.id)
          page.setDefaultTimeout(15_000)
          // BrowserView/WebContentsView 不是 BrowserWindow；按产品工作台接口释放。
          page.close = async () => { await app.evaluate((_electron, id) => globalThis.terminalWorkbenches.close(id), created.id) }
          pages.push(page)
          return page
        },
      }
      contexts.push(context)
      return context
    },
  }
}
