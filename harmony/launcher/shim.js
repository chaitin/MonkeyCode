/**
 * OpenHarmony / HarmonyOS 平台的 Electron API 兼容层。
 *
 * 背景：鸿蒙版 Electron（实测 40.1.0 / Chromium 144.0.7559.76 / Node 24.11.1）
 * 的适配层尚未实现部分 Electron API。按官方 API 文档（oh-electron/docs/api），
 * 以下 API 标注「不支持」：
 *   - app.releaseSingleInstanceLock
 *   - app.on('second-instance')
 *   - app.setAsDefaultProtocolClient / app.isDefaultProtocolClient  （官方替代方案是 DeepLink）
 *   - BrowserWindow.setTitleBarOverlay / setMenuBarVisibility
 *
 * 本文件在 main 之前执行，采用「仅缺失时补齐」的策略：
 *   - 若宿主已实现该 API，保持原样，不做任何覆盖
 *   - 若缺失，补一个安全的空实现，避免调用点抛 TypeError 导致启动失败
 *   - 补齐/保留的清单会打到日志，便于对照真机实际情况修正文档认知
 *
 * 注意：这是「能跑起来」的最小兼容层，不是功能等价实现。
 * 补出来的行为（如协议查询恒为 true）与桌面平台语义不同，后续需按平台能力重新设计。
 */
'use strict'

const electron = require('electron')
const { app, BrowserWindow, safeStorage } = electron

const patched = []
const kept = []

/**
 * 只在属性缺失时补一个实现。已存在则原样保留。
 * Electron 的 API 对象来自 V8 绑定，属性一般可写，但个别是只读 getter，故用 defineProperty 并容错。
 */
function ensure(target, name, impl, label) {
  if (!target) return
  try {
    if (typeof target[name] === 'function') {
      kept.push(label || name)
      return
    }
    Object.defineProperty(target, name, {
      value: impl,
      writable: true,
      configurable: true,
      enumerable: false,
    })
    patched.push(label || name)
  } catch (error) {
    // 补不上也要继续，让真正的调用点去暴露问题
    console.warn(`[oh-shim] 无法补齐 ${label || name}: ${error && error.message}`)
  }
}

// ── 单实例锁 ────────────────────────────────────────────────────────────────
// index.ts:273 用 `if (!app.requestSingleInstanceLock()) app.quit()` 做启动守卫。
// 宿主未实现时返回 undefined（falsy），应用会直接退出，因此这里补为 true（视为已获得锁）。
// 副作用：无法阻止第二个实例启动。鸿蒙上多实例由 module.json5 的 multiAppMode 控制。
ensure(app, 'requestSingleInstanceLock', () => true, 'app.requestSingleInstanceLock')
ensure(app, 'releaseSingleInstanceLock', () => {}, 'app.releaseSingleInstanceLock')

// ── 协议注册（app-links.ts）─────────────────────────────────────────────────
// 官方替代方案是 DeepLink（module.json5 配 scheme + 监听 app.on('open-url')）。
// open-url 本身宿主支持，这里只让注册/查询调用不再抛错。
ensure(app, 'setAsDefaultProtocolClient', () => true, 'app.setAsDefaultProtocolClient')
ensure(app, 'isDefaultProtocolClient', () => true, 'app.isDefaultProtocolClient')

// ── Windows 专有：跳转列表 / 应用用户模型 ID ─────────────────────────────────
ensure(app, 'setAppUserModelId', () => {}, 'app.setAppUserModelId')
ensure(app, 'setUserTasks', () => true, 'app.setUserTasks')
ensure(app, 'getJumpListSettings', () => ({ minItems: 0, removedItems: [] }), 'app.getJumpListSettings')
ensure(app, 'setJumpList', () => true, 'app.setJumpList')

// ── 窗口装饰 ────────────────────────────────────────────────────────────────
// index.ts:148 `if (process.platform !== 'darwin') win.setMenuBarVisibility(false)`
// 鸿蒙上 platform 为 'ohos'，条件成立，会走到这里。
const winProto = BrowserWindow && BrowserWindow.prototype
ensure(winProto, 'setTitleBarOverlay', function () {}, 'BrowserWindow#setTitleBarOverlay')
ensure(winProto, 'setMenuBarVisibility', function () {}, 'BrowserWindow#setMenuBarVisibility')
ensure(winProto, 'setWindowButtonVisibility', function () {}, 'BrowserWindow#setWindowButtonVisibility')

// ── safeStorage ────────────────────────────────────────────────────────────
// credentials.ts:37 的判定是 `process.platform !== 'linux' || [...].includes(getSelectedStorageBackend())`。
// 鸿蒙上 platform 为 'ohos'，左侧短路为 true，正常不会调用本方法；
// 这里仍补一个实现，避免将来平台判定变化时抛错。
ensure(safeStorage, 'getSelectedStorageBackend', () => 'unknown', 'safeStorage.getSelectedStorageBackend')

// ── 启动诊断 ────────────────────────────────────────────────────────────────
// 这些值决定 main 里的资源路径分支（webDir / resourcesDir / isPackaged），出问题时先看这里。
console.log('[oh-shim] ===== 运行时诊断 =====')
console.log('[oh-shim] platform          =', process.platform)
console.log('[oh-shim] arch              =', process.arch)
console.log('[oh-shim] isPackaged        =', app.isPackaged)
console.log('[oh-shim] resourcesPath     =', process.resourcesPath)
console.log('[oh-shim] appPath           =', app.getAppPath())
console.log('[oh-shim] userData          =', app.getPath('userData'))
console.log('[oh-shim] versions          =', JSON.stringify({
  electron: process.versions.electron,
  chrome: process.versions.chrome,
  node: process.versions.node,
}))
console.log(`[oh-shim] 已补齐 ${patched.length} 个 API:`, patched.join(', ') || '(无)')
console.log(`[oh-shim] 宿主已实现 ${kept.length} 个:`, kept.join(', ') || '(无)')
console.log('[oh-shim] ======================')
