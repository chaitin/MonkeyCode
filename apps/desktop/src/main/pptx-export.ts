/**
 * [INPUT]: 依赖工作区导出清单、设计技能导出器和 Electron 离屏窗口。
 * [OUTPUT]: 生成可编辑 PPTX 并逐页校验，客户端差异接受绑定同一文件摘要；预览优先复用未变产物，按幻灯片尺寸建立原稿视口，新报告跟随发起窗口语言，保存门禁独立且快照失效使用共享错误码。
 * [POS]: 桌面导出边界；校验文件路径并复用现有导出算法。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
import { createHash, randomUUID } from 'node:crypto'
import { readFile, realpath, stat, writeFile } from 'node:fs/promises'
import { basename, isAbsolute, join, relative, resolve, sep } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { app, BrowserWindow, dialog, session, shell, type IpcMainInvokeEvent } from 'electron'
import type { SlideDeckExportRequest, SlideDeckExportResult, SlideDeckValidation } from '@monkeyai/host-bridge'
import { ErrorCode, imageCapabilityFailure } from '@monkeyai/protocol'
import { trustedWindow } from './ipc'
import { PptxDeliveryCache } from './pptx-delivery-cache'
import { validatePptxLayout, type LayoutSourcePage } from './pptx-layout-validation'

// Desktop editable PPTX export. Reuses the skill exporter, but renders in an offscreen
// BrowserWindow so users do not need Playwright or a separate Chromium install.

const MANIFEST = /^\.monkeyai\/design\/[^/]+\/slide-manifest\.json$/
const OUTPUT = 'presentation.pptx'
const SLIDE_VIEWPORT = { width: 1920, height: 1080 } as const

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

interface ExportPage extends LayoutSourcePage {
  addScriptTag(options: { content: string }): Promise<void>
}

function createPage(roots: string[], scripts: boolean, onRead?: (file: string) => Promise<void>): ExportPage {
  const partition = `pptx-export-${randomUUID()}`
  const ses = session.fromPartition(partition)
  ses.webRequest.onBeforeRequest((details, callback) => {
    if (details.url.startsWith('data:')) {
      callback({ cancel: false })
      return
    }
    const fileOk = allowedFileUrl(details.url, roots)
    const blocked = details.resourceType === 'script' || details.resourceType === 'object' || details.resourceType === 'media' || !fileOk
    if (blocked || !onRead) callback({ cancel: blocked })
    else void onRead(fileURLToPath(details.url)).then(() => callback({ cancel: false }), () => callback({ cancel: true }))
  })
  const win = new BrowserWindow({
    show: false,
    frame: false,
    useContentSize: true,
    ...SLIDE_VIEWPORT,
    enableLargerThanScreen: true,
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
  // 小屏桌面可能缩小窗口的初始尺寸。按原稿设置内容区后再载入页面。
  win.setContentSize(SLIDE_VIEWPORT.width, SLIDE_VIEWPORT.height)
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
      const source = `(${fn.toString()})(${args.map(arg => JSON.stringify(arg)).join(',')})`
      return win.webContents.executeJavaScript(source, false)
    },
    async addScriptTag({ content }) {
      if (!scripts) throw new Error(ErrorCode.editableExportEngineUnavailable)
      await win.webContents.executeJavaScript(content, false)
    },
    async capture(bounds) {
      return (await win.webContents.capturePage(bounds)).toPNG()
    },
    async close() {
      if (!win.isDestroyed()) win.destroy()
    },
  }
}

let tail: Promise<unknown> = Promise.resolve()

export function exportSlideDeck(event: IpcMainInvokeEvent, cwd: string, request: SlideDeckExportRequest): Promise<SlideDeckExportResult> {
  const job = tail.then(() => exportSlideDeckNow(trustedWindow(event), cwd, request), () => exportSlideDeckNow(trustedWindow(event), cwd, request))
  tail = job.then(() => undefined, () => undefined)
  return job
}

/** 执行端导出只写工作区；控制端保存复用文件下载通道。 */
export function exportSlideDeckToWorkspace(cwd: string, request: SlideDeckExportRequest): Promise<SlideDeckExportResult> {
  const run = () => exportSlideDeckNow(null, cwd, { ...request, saveDialog: false })
  const job = tail.then(run, run)
  tail = job.then(() => undefined, () => undefined)
  return job
}

async function exportSlideDeckNow(owner: BrowserWindow | null, cwdInput: string, request: SlideDeckExportRequest): Promise<SlideDeckExportResult> {
  const workspace = { cwd: cwdInput }
  if (!MANIFEST.test(request.manifestPath) || request.outputPath !== OUTPUT) throw new Error(ErrorCode.invalidPath)
  const fileName = basename(request.fileName)
  if (fileName !== request.fileName || !fileName.toLowerCase().endsWith('.pptx') || /[\\/:*?"<>|\0]/.test(fileName)) throw new Error(ErrorCode.invalidPath)
  const cwd = await realpath(workspace.cwd)
  const manifestFile = await realpath(workspaceFile(cwd, request.manifestPath))
  const outputFile = workspaceFile(cwd, request.outputPath)
  if (!inside(cwd, manifestFile) || !inside(cwd, outputFile)) throw new Error(ErrorCode.invalidPath)
  await stat(manifestFile)
  const skillRoot = await realpath(join(designExpertDir(), 'skills', 'ppt-designer'))
  const coreFile = join(skillRoot, 'scripts', 'editable_export_core.mjs')
  const cache = new PptxDeliveryCache([cwd, skillRoot], manifestFile, outputFile, `${app.getVersion()}:${process.versions.electron}:layout-check-v1`)
  await cache.prepare([coreFile, join(skillRoot, 'scripts', 'native_chart.mjs'), join(skillRoot, 'assets', 'dom-to-pptx.bundle.js.gz')])
  const cachedSlides = await cache.current()
  let validation = cachedSlides !== null ? await cache.validation() : null
  if (validation) {
    try {
      const report = await realpath(workspaceFile(cwd, validation.reportPath))
      if (!inside(cwd, report) || !(await stat(report)).isFile()) validation = null
    } catch { validation = null }
  }
  if (cachedSlides !== null && request.reuseExisting && request.saveDialog === false) {
    validation ??= { version: 1, status: 'unavailable', checkedSlides: 0, totalSlides: cachedSlides, outputDigest: createHash('sha256').update(await readFile(outputFile)).digest('hex'), reportPath: '', issues: [{ slide: 0, severity: 'warning', code: 'validation_unavailable', message: '当前预览复用已生成的 PPTX；排版报告不可用，需通过“校对排版”重新检查，不能将其标为通过。' }] }
    return { ...await saveExported(owner, outputFile, fileName, cachedSlides, false, validation), reused: true }
  }
  if (cachedSlides !== null && validation && validation.status !== 'unavailable') return { ...await saveExported(owner, outputFile, fileName, cachedSlides, request.saveDialog !== false, validation, request.acceptedWarningDigest), reused: true }
  const coreUrl = pathToFileURL(coreFile).href
  let core: { neutralizeSlideHtml(html: string): string; exportEditablePptx: (input: { manifestFile: string; output: string; openBrowser: (roots: { workspace: string; temp: string }) => Promise<{ openSourcePage: () => Promise<ExportPage>; openExportPage: () => Promise<ExportPage>; close: () => Promise<void> }> }) => Promise<{ slides: number; output: string }> }
  try {
    core = await import(coreUrl)
  } catch (error) {
    throw new Error(`pptx_export_unavailable: ${error instanceof Error ? error.message : 'missing_exporter'}`)
  }
  const exported = cachedSlides !== null ? { output: outputFile, slides: cachedSlides } : await core.exportEditablePptx({
    manifestFile,
    output: outputFile,
    openBrowser: async ({ workspace: root, temp }) => {
      const roots = [await realpath(root), await realpath(temp)]
      return {
        openSourcePage: async () => createPage(roots, false, async file => {
          if (inside(cwd, file) && !/^\.pptx-export-\d+-\d+\.html$/.test(basename(file))) await cache.capture(file)
        }),
        openExportPage: async () => createPage(roots, true),
        close: async () => {},
      }
    },
  })
  validation = await checkExportedPptx({
    cwd, manifestFile, outputFile: exported.output, language: request.language, neutralize: core.neutralizeSlideHtml,
    openSourcePage: async ignoredFile => createPage([cwd], false, async file => {
      if (file !== ignoredFile) await cache.capture(file)
    }),
  }, exported.slides)
  let recorded = false
  try {
    if (validation.reportPath) await cache.capture(workspaceFile(cwd, validation.reportPath))
    recorded = await cache.commit(exported.slides, validation)
  } catch {}
  if (!recorded) validation = { ...validation, status: 'unavailable', reportPath: '', issues: [...validation.issues, { slide: 0, severity: 'warning', code: 'validation_not_recorded', message: 'PPTX 已生成，可继续预览；校验记录未能保存或检查期间页面发生变化，不能将本轮标为通过。' }] }
  return { ...await saveExported(owner, exported.output, fileName, exported.slides, request.saveDialog !== false, validation, request.acceptedWarningDigest), reused: cachedSlides !== null }
}

async function checkExportedPptx(input: Parameters<typeof validatePptxLayout>[0], slideCount: number): Promise<SlideDeckValidation> {
  try { return await validatePptxLayout(input) }
  catch (error) {
    const imageFailure = imageCapabilityFailure(error)
    // 排版检查是独立的质量结果，不能把已经生成的文件变成“生成失败”。
    const message = imageFailure
      ? '图片组件不可用，无法执行排版校验；已有 PPTX 可以继续预览和下载。'
      : 'PPTX 已生成，可继续预览；排版检查或报告写入未完成，剩余问题尚未核实。'
    return { version: 1, status: 'unavailable', checkedSlides: 0, totalSlides: slideCount, outputDigest: createHash('sha256').update(await readFile(input.outputFile)).digest('hex'), reportPath: '', issues: [{ slide: 0, severity: 'warning', code: imageFailure?.error ?? 'validation_unavailable', ...(imageFailure ? { imageFailure } : {}), message }] }
  }
}

async function saveExported(owner: BrowserWindow | null, outputFile: string, fileName: string, slideCount: number, saveDialog: boolean, validation: SlideDeckValidation, acceptedWarningDigest?: string): Promise<SlideDeckExportResult> {
  const result = { saved: false, workspacePath: outputFile, slideCount, validation, validationAccepted: validation.status === 'passed' }
  if (!saveDialog || validation.status === 'failed' || validation.status === 'unavailable') return result
  if (acceptedWarningDigest !== undefined && acceptedWarningDigest !== validation.outputDigest) throw new Error(ErrorCode.pptxValidationStale)
  if (validation.status === 'warning') {
    // 差异确认使用客户端统一对话框；宿主只接受用户看到的同一版本。
    if (acceptedWarningDigest !== validation.outputDigest) return result
    result.validationAccepted = true
  }
  if (!owner) throw new Error(ErrorCode.workspaceHostUnavailable)
  const dialogResult = await dialog.showSaveDialog(owner, {
    defaultPath: join(app.getPath('downloads'), fileName),
    filters: [{ name: 'PowerPoint', extensions: ['pptx'] }],
  })
  if (!dialogResult.canceled && dialogResult.filePath) {
    // 保存检查过的不可变字节快照，防止保存框打开期间同名文件被替换。
    const bytes = await readFile(outputFile)
    if (createHash('sha256').update(bytes).digest('hex') !== validation.outputDigest) throw new Error(ErrorCode.pptxValidationStale)
    await writeFile(dialogResult.filePath, bytes)
    return { ...result, saved: true, path: dialogResult.filePath }
  }
  shell.showItemInFolder(outputFile)
  return result
}
