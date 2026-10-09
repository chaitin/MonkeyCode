/**
 * [INPUT]: 依赖本机 Electron 分发包、桌面工程路径和 macOS 的 plist、签名工具。
 * [OUTPUT]: 原子发布声明 monkeyai-dev 协议的开发包，返回 Electron 可执行文件路径。
 * [POS]: 开发启动边界；保留 Electron 文件名以维持开发模式，不修改依赖包或安装版。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
import { execFileSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { constants, cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'

const LAUNCH_SERVICES = '/System/Library/Frameworks/CoreServices.framework/Frameworks/LaunchServices.framework/Support/lsregister'

export function prepareDevApp({ desktopDir, electronPath, platform = process.platform, webURL = process.env.MONKEYAI_WEB_URL, run = execFileSync }) {
  if (platform !== 'darwin') return electronPath
  desktopDir = resolve(desktopDir)
  const source = resolve(electronPath, '../../..')
  const sourcePlist = join(source, 'Contents/Info.plist')
  const manifest = JSON.parse(readFileSync(join(desktopDir, 'package.json'), 'utf8'))
  // 系统冷启动不会带 pnpm 的工作目录和环境变量；入口直接指向当前工程。
  const bootstrap = `const { app } = require('electron');
app.setAppPath(${JSON.stringify(desktopDir)});
${webURL ? `process.env.MONKEYAI_WEB_URL ??= ${JSON.stringify(webURL)};` : ''}
require(${JSON.stringify(desktopDir)});
`
  const plist = JSON.parse(run('/usr/bin/plutil', ['-convert', 'json', '-o', '-', sourcePlist], { encoding: 'utf8' }))
  Object.assign(plist, {
    CFBundleIdentifier: 'com.chaitin.monkeyai.dev',
    CFBundleName: 'MonkeyAI Dev',
    CFBundleDisplayName: 'MonkeyAI Dev',
    CFBundleURLTypes: [{ CFBundleURLName: 'MonkeyAI Dev', CFBundleURLSchemes: ['monkeyai-dev'], CFBundleTypeRole: 'Viewer' }],
  })
  const appPackage = { name: manifest.name, productName: manifest.productName, version: manifest.version, main: 'index.cjs' }
  const revision = createHash('sha256').update(JSON.stringify({ cacheVersion: 2, source, plist, appPackage, bootstrap })).digest('hex').slice(0, 16)
  const cache = join(desktopDir, '.cache/dev-electron', revision)
  const bundle = join(cache, 'MonkeyAI Dev.app')
  const executable = join(bundle, 'Contents/MacOS/Electron')
  const ready = join(cache, 'ready')
  if (!existsSync(ready) || !existsSync(executable)) {
    mkdirSync(dirname(cache), { recursive: true })
    // 构建只写独立临时目录，完整签名后再发布；并发启动不会删除对方正在使用的包。
    const staging = mkdtempSync(join(dirname(cache), `${revision}.tmp-`))
    const stagedBundle = join(staging, 'MonkeyAI Dev.app')
    try {
      cpSync(source, stagedBundle, { recursive: true, verbatimSymlinks: true, mode: constants.COPYFILE_FICLONE })
      run('/usr/bin/plutil', ['-convert', 'xml1', '-o', join(stagedBundle, 'Contents/Info.plist'), '-'], { input: JSON.stringify(plist) })
      const application = join(stagedBundle, 'Contents/Resources/app')
      mkdirSync(application, { recursive: true })
      writeFileSync(join(application, 'package.json'), JSON.stringify(appPackage))
      writeFileSync(join(application, 'index.cjs'), bootstrap)
      // 只修改了外层包的 plist 和入口；框架及 Helper 保留原签名。
      run('/usr/bin/codesign', ['--force', '--sign', '-', stagedBundle], { stdio: 'pipe' })
      writeFileSync(join(staging, 'ready'), revision)
      try {
        renameSync(staging, cache)
      } catch (error) {
        // 另一启动进程已发布同一版本时复用它，不能覆盖已经启动的可执行文件。
        if (!existsSync(ready) || !existsSync(executable)) throw error
      }
    } finally {
      rmSync(staging, { recursive: true, force: true })
    }
  }
  run(LAUNCH_SERVICES, ['-f', bundle], { stdio: 'pipe' })
  return executable
}
