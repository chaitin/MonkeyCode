/**
 * [INPUT]: 依赖独立 Electron 22、临时配置和最终安装包的资源副本。
 * [OUTPUT]: 按打包后的身份启动 app.asar；拒绝从资源副本之外加载应用模块。
 * [POS]: 实包启动探针的进程入口；不改写归档、发行程序或其 fuse，不注册系统协议。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
const { app, dialog } = require('electron')
const { readFileSync, realpathSync, mkdirSync } = require('node:fs')
const { dirname, isAbsolute, join, relative, sep } = require('node:path')
const Module = require('node:module')

const fail = error => {
  console.error('[packaged-startup] ' + (error?.stack || String(error)))
  app.exit(1)
}
// 启动失败必须交给构建进程，不能挂在原生错误框后等待人工点击。
process.removeAllListeners('uncaughtException')
process.on('uncaughtException', fail)
process.on('unhandledRejection', fail)
dialog.showErrorBox = (title, content) => fail(new Error(title + ': ' + content))

try {
  const { archive, profile } = JSON.parse(readFileSync(process.argv[process.argv.length - 1], 'utf8'))
  const resources = realpathSync(dirname(archive))
  const pkg = JSON.parse(readFileSync(join(archive, 'package.json'), 'utf8'))
  const appData = join(profile, 'appData')
  mkdirSync(appData, { recursive: true })
  app.setName(pkg.productName)
  app.setAppPath(archive)
  app.setPath('appData', appData)
  app.setPath('userData', profile)
  app.setPath('sessionData', profile)
  app.getVersion = () => pkg.version
  Object.defineProperty(app, 'isPackaged', { value: true })
  Object.defineProperty(process, 'resourcesPath', { value: resources })
  app.setAsDefaultProtocolClient = () => false
  app.isDefaultProtocolClient = () => false

  const modules = new Set()
  globalThis.__packagedStartup = { resources, archive, modules }
  const resolveFilename = Module._resolveFilename
  const builtins = new Set([...Module.builtinModules.map(id => id.replace(/^node:/, '')), 'electron', 'original-fs'])
  Module.globalPaths.length = 0
  Module._resolveFilename = function (...args) {
    const file = Reflect.apply(resolveFilename, this, args)
    if (builtins.has(file.replace(/^node:/, ''))) return file
    const resolved = realpathSync(file)
    const rel = relative(resources, resolved)
    if (rel === '..' || rel.startsWith('..' + sep) || isAbsolute(rel)) {
      throw new Error(`PACKAGED_MODULE_OUTSIDE: ${args[0]} -> ${resolved}`)
    }
    modules.add(resolved)
    return file
  }
  require(archive)
} catch (error) { fail(error) }
