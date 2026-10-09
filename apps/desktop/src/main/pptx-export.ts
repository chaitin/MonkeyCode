/**
 * [INPUT]: 依赖工作区导出清单、设计技能导出器和 Electron 离屏窗口。
 * [OUTPUT]: 提供 exportSlideDeck，生成并保存可编辑 PPTX。
 * [POS]: 桌面导出边界；校验文件路径并复用现有导出算法。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
import { randomUUID } from 'node:crypto'
import { copyFile, realpath, stat } from 'node:fs/promises'
import { basename, isAbsolute, join, relative, resolve, sep } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { app, BrowserWindow, dialog, session, shell, type IpcMainInvokeEvent } from 'electron'
import type { SlideDeckExportRequest, SlideDeckExportResult } from '@monkeyai/host-bridge'
import { ErrorCode } from '@monkeyai/protocol'
import { trustedWindow } from './ipc'

// Desktop editable PPTX export. Reuses the skill exporter, but renders in an offscreen
// BrowserWindow so users do not need Playwright or a separate Chromium install.

const MANIFEST = /^\.monkeyai\/design\/[^/]+\/slide-manifest\.json$/
const OUTPUT = 'presentation.pptx'

function designExpertDir(): string {
  return app.isPackaged ? join(process.resourcesPath, 'design-expert') : join(app.getAppPath(), '../../packages/design-expert')
}

function inside(root: string, file: string): boolean {
  const rel = relative(root, file)
  return rel !== '..' && !rel.startsWith(`..${sep}`) && !isAbsolute(rel)
}

function workspaceFile(cwd: string, value: string): string {
  if (!value || value.includes('\0') || isAbsolute(value) || value.split(/[\\/]/).includes('..')) throw new Error(ErrorCode.invalidPath)
  return resolve(cwd, value)
}

function allowedFileUrl(url: string, roots: string[]): boolean {
  if (!url.startsWith('file:')) return false
  try {
    const file = fileURLToPath(url)
    return roots.some(root => inside(root, file) || file === root)
  } catch {
    return false
  }
}

interface ExportPage {
  goto(url: string, options?: { timeout?: number }): Promise<void>
  evaluate(fn: (...args: never[]) => unknown, ...args: unknown[]): Promise<unknown>
  addScriptTag(options: { content: string }): Promise<void>
  close(): Promise<void>
}

function createPage(roots: string[], scripts: boolean): ExportPage {
  const partition = `pptx-export-${randomUUID()}`
  const ses = session.fromPartition(partition)
  ses.webRequest.onBeforeRequest((details, callback) => {
    if (details.url.startsWith('data:')) {
      callback({ cancel: false })
      return
    }
    const fileOk = allowedFileUrl(details.url, roots)
    const blocked = details.resourceType === 'script' || details.resourceType === 'object' || details.resourceType === 'media' || !fileOk
    callback({ cancel: blocked })
  })
  const win = new BrowserWindow({
    show: false,
    frame: false,
    useContentSize: true,
    width: 1920,
    height: 1080,
    paintWhenInitiallyHidden: true,
    webPreferences: {
      session: ses,
      sandbox: true,
      contextIsolation: true,
      nodeIntegration: false,
      javascript: true,
      webSecurity: true,
      backgroundThrottling: false,
    },
  })
  win.webContents.setWindowOpenHandler(() => ({ action: 'deny' }))
  win.webContents.on('will-navigate', (event, url) => {
    if (!url.startsWith('file:')) event.preventDefault()
  })
  win.webContents.on('will-redirect', event => event.preventDefault())
  const allow = (url: string) => {
    if (!allowedFileUrl(url, roots)) throw new Error(ErrorCode.invalidPath)
  }
  return {
    async goto(url) {
      allow(url)
      await win.loadURL(url)
      if (scripts) return
      await win.webContents.executeJavaScript(`(() => {
        for (const node of document.querySelectorAll('script')) {
          if ((node.getAttribute('type') || '').toLowerCase() !== 'application/json') node.remove()
        }
        for (const element of document.querySelectorAll('*')) {
          for (const attr of [...element.attributes]) if (/^on/i.test(attr.name)) element.removeAttribute(attr.name)
        }
      })()`, false)
    },
    async evaluate(fn, ...args) {
      const source = `return await (${fn.toString()})(${args.map(arg => JSON.stringify(arg)).join(',')})`
      return win.webContents.executeJavaScript(source, false)
    },
    async addScriptTag({ content }) {
      if (!scripts) throw new Error(ErrorCode.editableExportEngineUnavailable)
      await win.webContents.executeJavaScript(content, false)
    },
    async close() {
      if (!win.isDestroyed()) win.destroy()
    },
  }
}

let tail: Promise<unknown> = Promise.resolve()

export function exportSlideDeck(event: IpcMainInvokeEvent, cwd: string, request: SlideDeckExportRequest): Promise<SlideDeckExportResult> {
  const job = tail.then(() => exportSlideDeckNow(event, cwd, request), () => exportSlideDeckNow(event, cwd, request))
  tail = job.then(() => undefined, () => undefined)
  return job
}

async function exportSlideDeckNow(event: IpcMainInvokeEvent, cwdInput: string, request: SlideDeckExportRequest): Promise<SlideDeckExportResult> {
  const workspace = { cwd: cwdInput }
  if (!MANIFEST.test(request.manifestPath) || request.outputPath !== OUTPUT) throw new Error(ErrorCode.invalidPath)
  const fileName = basename(request.fileName)
  if (fileName !== request.fileName || !fileName.toLowerCase().endsWith('.pptx') || /[\\/:*?"<>|\0]/.test(fileName)) throw new Error(ErrorCode.invalidPath)
  const cwd = await realpath(workspace.cwd)
  const manifestFile = workspaceFile(cwd, request.manifestPath)
  const outputFile = workspaceFile(cwd, request.outputPath)
  if (!inside(cwd, manifestFile) || !inside(cwd, outputFile)) throw new Error(ErrorCode.invalidPath)
  await stat(manifestFile)
  const skillRoot = join(designExpertDir(), 'skills', 'ppt-designer')
  const coreUrl = pathToFileURL(join(skillRoot, 'scripts', 'editable_export_core.mjs')).href
  let core: { exportEditablePptx: (input: { manifestFile: string; output: string; openBrowser: (roots: { workspace: string; temp: string }) => Promise<{ openSourcePage: () => Promise<ExportPage>; openExportPage: () => Promise<ExportPage>; close: () => Promise<void> }> }) => Promise<{ slides: number; output: string }> }
  try {
    core = await import(coreUrl)
  } catch (error) {
    throw new Error(`pptx_export_unavailable: ${error instanceof Error ? error.message : 'missing_exporter'}`)
  }
  const owner = trustedWindow(event)
  const exported = await core.exportEditablePptx({
    manifestFile,
    output: outputFile,
    openBrowser: async ({ workspace: root, temp }) => {
      const roots = [await realpath(root), await realpath(temp)]
      return {
        openSourcePage: async () => createPage(roots, false),
        openExportPage: async () => createPage(roots, true),
        close: async () => {},
      }
    },
  })
  const dialogResult = await dialog.showSaveDialog(owner, {
    defaultPath: join(app.getPath('downloads'), fileName),
    filters: [{ name: 'PowerPoint', extensions: ['pptx'] }],
  })
  if (!dialogResult.canceled && dialogResult.filePath) {
    await copyFile(exported.output, dialogResult.filePath)
    return { saved: true, path: dialogResult.filePath, workspacePath: exported.output, slideCount: exported.slides }
  }
  shell.showItemInFolder(exported.output)
  return { saved: false, workspacePath: exported.output, slideCount: exported.slides }
}
