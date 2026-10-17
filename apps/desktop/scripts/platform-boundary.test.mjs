/**
 * [INPUT]: 依赖 TypeScript 符号解析、桌面源码与平台安装接口。
 * [OUTPUT]: 阻止 main/preload 直接调用版本敏感 Electron API，验证平台安装顺序。
 * [POS]: 平台边界门禁；通过真实类型区分 NativeView 与 Electron 原生视图。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { fileURLToPath } from 'node:url'
import { resolve } from 'node:path'
import { loadPlatformModule } from './modern-platform-fixture.mjs'

const require = createRequire(import.meta.url)
const ts = require('typescript')
const desktop = resolve(fileURLToPath(new URL('..', import.meta.url))).replaceAll('\\', '/')
const config = ts.readConfigFile(desktop + '/tsconfig.json', ts.sys.readFile)
const parsed = ts.parseJsonConfigFileContent(config.config, ts.sys, desktop)
const fixture = desktop + '/src/main/__platform-boundary.ts'
const source = `
import { WebContentsView as View, net as network, protocol, webUtils } from 'electron'
import type { BrowserWindow } from 'electron'
import type { NativeView } from '../platform'
declare const owner: BrowserWindow
declare const wrapped: NativeView
const view = new View()
owner.contentView.addChildView(view)
owner.contentView.removeChildView(view)
owner.webContents.mainFrame.isDestroyed()
view.setVisible(true)
view.webContents.navigationHistory.goBack()
view.webContents.on('will-frame-navigate', () => {})
protocol.handle('x', () => new Response())
network.fetch('https://example.com')
const { fetch: aliasedFetch } = network
network['fetch']('https://example.com')
webUtils.getPathForFile({} as File)
wrapped.setVisible(true)
`
const compilerHost = ts.createCompilerHost(parsed.options)
const getSourceFile = compilerHost.getSourceFile.bind(compilerHost)
compilerHost.getSourceFile = (file, ...args) => file === fixture ? ts.createSourceFile(file, source, ts.ScriptTarget.Latest, true) : getSourceFile(file, ...args)
const program = ts.createProgram([...parsed.fileNames, fixture], parsed.options, compilerHost)
const checker = program.getTypeChecker()
const always = new Set(['WebContentsView', 'contentView', 'addChildView', 'removeChildView', 'setVisible', 'navigationHistory', 'getPathForFile'])

function violations(file) {
  const found = new Set()
  function visit(node) {
    if (ts.isStringLiteralLike(node) && node.text === 'will-frame-navigate') found.add(node.text)
    let symbol = checker.getSymbolAtLocation(node)
    if (symbol?.flags & ts.SymbolFlags.Alias) symbol = checker.getAliasedSymbol(symbol)
    if (symbol?.declarations?.some(decl => /[/\\]electron[/\\]electron\.d\.ts$/.test(decl.getSourceFile().fileName))) {
      const name = symbol.getName()
      if (always.has(name)) found.add(name)
      if (name === 'isDestroyed' && symbol.declarations.some(decl => decl.parent.name?.getText() === 'WebFrameMain')) found.add('WebFrameMain.isDestroyed')
      if (name === 'fetch' || name === 'handle') {
        for (const decl of symbol.declarations) {
          let parent = decl.parent
          while (parent && !ts.isSourceFile(parent)) {
            if ((name === 'fetch' ? ['net', 'Net', 'Session'] : ['Protocol']).includes(parent.name?.getText())) found.add(name === 'fetch' ? 'net.fetch' : 'protocol.handle')
            parent = parent.parent
          }
        }
      }
    }
    ts.forEachChild(node, visit)
  }
  visit(file)
  return [...found].sort()
}

test('main 与 preload 只能经平台调用版本敏感 API', () => {
  const found = program.getSourceFiles().filter(file => file.fileName !== fixture && /[/\\]src[/\\](main|preload)[/\\]/.test(file.fileName))
    .flatMap(file => violations(file).map(api => `${file.fileName}: ${api}`))
  assert.deepEqual(found, [])
})

test('门禁识别别名、解构与下标访问，允许 NativeView 的同名方法', () => {
  assert.deepEqual(violations(program.getSourceFile(fixture)), [...always, 'will-frame-navigate', 'net.fetch', 'protocol.handle', 'WebFrameMain.isDestroyed'].sort())
})

test('现代入口先安装平台，未安装和重复安装均报错', () => {
  const registry = loadPlatformModule('index')
  assert.throws(() => registry.desktopPlatform(), /not been installed/)
  const platform = {}
  const entry = ts.transpileModule(readFileSync(new URL('../src/main-entry.ts', import.meta.url), 'utf8'), { compilerOptions: { module: ts.ModuleKind.CommonJS } }).outputText
  let businessLoaded = false
  new Function('require', 'exports', entry)(id => {
    if (id === './platform/install-modern') return loadPlatformModule('install-modern', { './index': registry, './modern': { modernPlatform: platform }, '@monkeyai/design-provider?modulePath': 'design-fixture' })
    assert.equal(id, './main/index')
    assert.deepEqual(registry.desktopPlatform(), { ...platform, designProviderEntry: 'design-fixture' })
    businessLoaded = true
  }, {})
  assert.equal(businessLoaded, true)
  assert.throws(() => registry.installDesktopPlatform(platform), /already installed/)
})
