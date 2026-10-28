/**
 * [INPUT]: 已内联素材的 HTML、目标尺寸、父级取消信号及随包字体加载器。
 * [OUTPUT]: 用独立无头浏览器截图，失败最多新建进程以软件渲染重试一次；退出时强制回收进程树与临时资料。
 * [POS]: 可显式选择的截图备用通道；不复用客户端渲染器或用户浏览器资料，不自动下载浏览器；已有预览错误统一引用共享错误码。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
import { existsSync } from 'node:fs'
import { homedir } from 'node:os'
import { join } from 'node:path'
import { randomUUID } from 'node:crypto'
import type { BrowserServer, BrowserType, CDPSession } from 'playwright-core'
import sharp from 'sharp'
import { createPreviewTask, createPreviewTrace, previewError, type PreviewTrace } from '@monkeyai/capability-kit'
import { ErrorCode } from '@monkeyai/protocol'
import { HTML_PREVIEW_POLICY, MAX_RENDER_BYTES } from './html-preview'
import { preparePosterFonts, type PosterFontTarget } from './poster-fonts'
import { visuallyBlank, isTransparent } from './preview-image'

export function previewBrowserExecutable(platform = process.platform, env = process.env, home = homedir()): string {
  if (env.MONKEYAI_PREVIEW_BROWSER) {
    if (!existsSync(env.MONKEYAI_PREVIEW_BROWSER)) throw previewError('canvas_preview_browser_not_found')
    return env.MONKEYAI_PREVIEW_BROWSER
  }
  const candidates = platform === 'win32'
    ? [env.PROGRAMFILES, env['PROGRAMFILES(X86)'], env.LOCALAPPDATA].filter((root): root is string => !!root).flatMap(root => [join(root, 'Microsoft/Edge/Application/msedge.exe'), join(root, 'Google/Chrome/Application/chrome.exe')])
    : platform === 'darwin'
      ? ['/Applications/Google Chrome.app/Contents/MacOS/Google Chrome', '/Applications/Microsoft Edge.app/Contents/MacOS/Microsoft Edge', join(home, 'Applications/Google Chrome.app/Contents/MacOS/Google Chrome')]
      : ['/usr/bin/google-chrome', '/usr/bin/google-chrome-stable', '/usr/bin/microsoft-edge', '/usr/bin/chromium', '/usr/bin/chromium-browser', '/snap/bin/chromium']
  const executable = candidates.find(path => existsSync(path))
  if (!executable) throw previewError('canvas_preview_browser_not_found')
  return executable
}

interface BrowserPreviewOptions {
  content: string
  width: number
  height: number
  requestId: string
  signal?: AbortSignal
  log?: (line: string) => void
  fontFamilies: string[]
  fontCss: (targets: PosterFontTarget[]) => string
}

export async function renderBrowserPreview(input: BrowserPreviewOptions): Promise<string> {
  // 新驱动只在显式选择备用通道时加载；不能破坏 Electron 22 / Node 16 的默认截图路径。
  if (Number(process.versions.node.split('.')[0]) < 20) throw previewError('canvas_preview_browser_runtime_unsupported')
  if (Buffer.byteLength(input.content) > MAX_RENDER_BYTES) throw previewError(ErrorCode.invalidHtmlPreview)
  const task = createPreviewTask(50_000, input.signal)
  const base = createPreviewTrace(input.requestId, 'independent-browser', input.log)
  const trace: PreviewTrace = { ...base, step: (stage, run) => base.step(stage, () => task.run(run)) }
  try {
    const executable = previewBrowserExecutable()
    const { chromium } = await trace.step('browser-driver', () => import('playwright-core'))
    for (let attempt = 0; attempt < 2; attempt++) {
      task.check()
      let retryable = true
      try {
        return await browserAttempt(input, chromium, executable, attempt === 1, task.signal, trace, stage => { retryable = stage !== 'fonts' })
      } catch (error) {
        task.check()
        if (attempt || !retryable || (error as { code?: string })?.code === 'canvas_preview_browser_cleanup_failed') throw error
        trace.event('browser-software-retry', 'selected')
      }
    }
    throw previewError(ErrorCode.htmlPreviewUnavailable)
  } finally { task.close(); trace.close() }
}

async function browserAttempt(input: BrowserPreviewOptions, chromium: BrowserType, executable: string, software: boolean, signal: AbortSignal, trace: PreviewTrace, stage: (name: string) => void): Promise<string> {
  const task = createPreviewTask(24_000, signal, 'canvas_preview_browser_attempt_timeout')
  const step = <T>(name: string, run: () => T | Promise<T>) => trace.step(name, () => task.run(run))
  let server: BrowserServer | undefined
  let killing: Promise<void> | undefined
  let launch: Promise<BrowserServer> | undefined
  // BrowserServer.kill 是操作系统级进程树终止，不依赖页面或截图协议继续响应。
  const kill = () => {
    if (server && !killing) {
      killing = server.kill()
      void killing.catch(() => { trace.event('browser-process-cleanup', 'error') })
    }
  }
  task.signal.addEventListener('abort', kill, { once: true })
  try {
    task.check()
    stage('launch')
    trace.event('browser-attempt', 'start', { software })
    const env = { ...process.env }
    delete env.NODE_OPTIONS
    delete env.ELECTRON_RUN_AS_NODE
    // 独立临时 profile 由驱动创建并在强制退出后清理；沙箱明确开启。
    launch = chromium.launchServer({ executablePath: executable, headless: true, chromiumSandbox: true, host: '127.0.0.1', timeout: 12_000, env, args: software ? ['--disable-gpu'] : [] })
    launch.then(value => { server = value; if (task.signal.aborted) kill() }, () => {})
    server = await step('browser-launch', () => launch!)
    const pid = server.process().pid
    trace.event('browser-process', 'started', { pid, software })
    server.once('close', () => { trace.event('browser-process', 'exited', { pid }); task.cancel(previewError(ErrorCode.htmlPreviewUnavailable)) })
    const browser = await step('browser-connect', () => chromium.connect(server!.wsEndpoint(), { timeout: 8_000 }))
    const context = await step('browser-context', () => browser.newContext({ viewport: { width: input.width, height: input.height }, deviceScaleFactor: 1, serviceWorkers: 'block', acceptDownloads: false }))
    const page = await step('browser-page', () => context.newPage())
    page.on('crash', () => task.cancel(previewError(ErrorCode.htmlPreviewUnavailable)))
    page.on('popup', popup => { void popup.close().catch(() => {}) })
    const url = 'https://' + randomUUID() + '.monkeyai-preview.invalid/index.html'
    // about: 只承载原有 srcdoc 图层；其它文档请求和本机文件访问仍一律拒绝。
    const policy = HTML_PREVIEW_POLICY.replace("frame-src 'none'", 'frame-src about:') + "; object-src 'none'"
    let served = false
    await step('browser-resource-policy', () => context.route('**/*', async route => {
      const request = route.request()
      if (!served && request.url() === url && request.isNavigationRequest() && request.frame() === page.mainFrame()) {
        served = true
        await route.fulfill({ status: 200, headers: { 'Content-Type': 'text/html; charset=utf-8', 'Content-Security-Policy': policy, 'Referrer-Policy': 'no-referrer', 'Cache-Control': 'no-store' }, body: input.content })
      } else if (request.url().startsWith('https:') && ['image', 'media'].includes(request.resourceType())) await route.continue()
      else await route.abort('blockedbyclient')
    }))
    stage('load')
    await step('browser-load', () => page.goto(url, { waitUntil: 'domcontentloaded', timeout: 18_000 }))
    if (input.content.includes('<body data-monkeyai-poster-preview')) {
      stage('fonts')
      const cdp = await step('browser-font-session', () => context.newCDPSession(page))
      let attached = false
      await step('browser-poster-fonts', () => preparePosterFonts({
        executeJavaScript: code => page.evaluate(code),
        debugger: {
          isAttached: () => attached,
          attach: () => { attached = true },
          detach: () => { attached = false },
          sendCommand: (method, params) => cdp.send(method as Parameters<CDPSession['send']>[0], params),
        },
      }, input.fontFamilies, input.fontCss, { ...trace, step }))
    }
    stage('capture')
    await step('browser-assets', () => page.evaluate(async () => {
      const ready = async (doc: Document) => {
        await doc.fonts.ready
        await Promise.all([...doc.images].map(image => image.decode().catch(() => {})))
      }
      await ready(document)
      await Promise.all([...document.querySelectorAll('iframe')].map(async frame => {
        if (frame.contentDocument) await ready(frame.contentDocument)
      }))
      await new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)))
    }))
    const png = await step('browser-screenshot', () => page.screenshot({ type: 'png', omitBackground: true, timeout: 18_000 }))
    const decoded = await step('browser-image-check', () => sharp(png).ensureAlpha().raw().toBuffer({ resolveWithObject: true }))
    if (decoded.info.width !== input.width || decoded.info.height !== input.height) throw previewError(ErrorCode.htmlPreviewUnavailable)
    if (visuallyBlank(input.width, input.height, decoded.data)) throw previewError('canvas_preview_blank')
    if (isTransparent(decoded.data)) return 'data:image/png;base64,' + png.toString('base64')
    const jpeg = await step('browser-image-encode', () => sharp(png).jpeg({ quality: 95 }).toBuffer())
    return 'data:image/jpeg;base64,' + jpeg.toString('base64')
  } finally {
    task.signal.removeEventListener('abort', kill)
    kill()
    // 启动尚未就绪时，驱动自己的 12 秒启动期限也会回收进程；迟到成功必须先销毁再离开。
    try {
      if (launch && !server) { await launch.then(value => { server = value; kill() }, () => {}) }
      if (killing) await killing
      trace.event('browser-process-cleanup', 'done')
    } catch { throw previewError('canvas_preview_browser_cleanup_failed') }
    finally { task.close() }
  }
}
