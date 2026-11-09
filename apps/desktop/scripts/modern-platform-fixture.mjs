/**
 * [INPUT]: 依赖平台源码、TypeScript 转译与各宿主测试的 Electron 替身。
 * [OUTPUT]: 提供真实现代适配器、窗口登记与烟测模块输出。
 * [POS]: 视图宿主回归共用的原生边界替身；不复制平台行为。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
import { readFileSync, writeFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { join } from 'node:path'

const require = createRequire(import.meta.url)
const ts = require('typescript')

export function loadPlatformModule(name, dependencies = {}) {
  const source = readFileSync(new URL(`../src/platform/${name}.ts`, import.meta.url), 'utf8')
  const code = ts.transpileModule(source, { compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 } }).outputText
  const module = { exports: {} }
  new Function('require', 'exports', 'module', code)(id => id in dependencies ? dependencies[id] : require(id), module.exports, module)
  return module.exports
}

export function modernPlatformFixture(electron) {
  const owners = new Map(), contents = new Map()
  const track = value => {
    const wc = value.webContents
    wc.id ??= contents.size + 1
    contents.set(wc.id, wc)
  }
  // 普通 View 只保存层级；窗口归属沿层级传给原生页面替身。
  class View {
    children = []; visible = true
    get owner() { return this.parent?.owner ?? this.window }
    set owner(value) { this.window = value; for (const child of this.children) child.owner = value }
    addChildView(child) { this.children.push(child); child.parent = this; child.owner = this.owner }
    removeChildView(child) { this.children = this.children.filter(item => item !== child); child.parent = null; child.owner = undefined }
    setBounds(bounds) { this.bounds = bounds }
    setBorderRadius(radius) { this.radius = radius }
    setVisible(visible) { this.visible = visible }
  }
  const native = { View, ...electron }
  if (electron.WebContentsView) native.WebContentsView = class extends electron.WebContentsView {
    constructor(options) { super(options); track(this) }
  }
  native.BrowserWindow = typeof electron.BrowserWindow === 'function' ? class extends electron.BrowserWindow {
    constructor(options) { super(options); track(this) }
  } : { ...electron.BrowserWindow }
  native.BrowserWindow.fromId = id => owners.get(id)
  native.webContents = { fromId: id => contents.get(id) }
  const platform = loadPlatformModule('modern', { electron: native, './frame-navigation': loadPlatformModule('frame-navigation'), './network': loadPlatformModule('network', { electron: native }) }).modernPlatform
  return {
    electron: native,
    desktopPlatform: () => platform,
    registerWindow: window => { owners.set(window.id, window); return window },
  }
}

/** 真实 Electron 烟测在临时目录加载同一份平台源码。 */
export function writeModernPlatform(directory) {
  const files = { index: 'platform', modern: 'platform-modern', 'frame-navigation': 'frame-navigation', network: 'network' }
  for (const [name, output] of Object.entries(files)) {
    const source = readFileSync(new URL(`../src/platform/${name}.ts`, import.meta.url), 'utf8')
    let code = ts.transpileModule(source, { compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 } }).outputText
    for (const [dependency, target] of Object.entries(files)) code = code.replaceAll(`require("./${dependency}")`, `require("./${target}.cjs")`)
    writeFileSync(join(directory, `${output}.cjs`), code)
  }
}
