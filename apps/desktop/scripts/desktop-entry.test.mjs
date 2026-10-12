/**
 * [INPUT]: 依赖 desktop-entry、Electron 与 os 替身、临时 XDG 数据目录。
 * [OUTPUT]: 验证入口检测、.desktop 内容、图标安装与原生提示开关。
 * [POS]: Linux Wayland 图标来源回归；不改写本机真实的用户目录。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { createRequire } from 'node:module'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

const require = createRequire(import.meta.url)
const ts = require('typescript')
const source = readFileSync(new URL('../src/main/desktop-entry.ts', import.meta.url), 'utf8')
const code = ts.transpileModule(source, { compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 } }).outputText

// 源图是 1024 的 icon.png：测试里用替身，resize 只记录请求的尺寸，不做真实像素运算。
// process 与 node:os 都换成替身，所有写入都落在临时目录。
function fixture({ env = {}, platform = 'linux', iconEmpty = false, prefs = {}, dialogResponse = { response: 1, checkboxChecked: false } } = {}) {
  const home = mkdtempSync(join(tmpdir(), 'monkeyai-desktop-entry-'))
  const sizes = []
  const logs = []
  const commands = []
  const patches = []
  const dialogs = []
  const window = { isDestroyed: () => false }
  const process = { platform, env: { ...env } }
  const module = { exports: {} }
  const dependencies = {
    electron: {
      dialog: {
        showMessageBox: async (...args) => {
          dialogs.push(args.at(-1))
          return dialogResponse
        },
      },
      nativeImage: {
        createFromPath: () => ({
          isEmpty: () => iconEmpty,
          resize: ({ width }) => {
            sizes.push(width)
            return { toPNG: () => Buffer.from(`png-${width}`) }
          },
        }),
      },
    },
    'node:os': { homedir: () => home },
    '@monkeyai/protocol': require('@monkeyai/protocol'),
    './paths': { resourcesDir: '/resources' },
    './logging': { writeLog: (...args) => logs.push(args) },
    './prefs': { readPrefs: () => prefs, writePrefsPatch: patch => { patches.push(patch); return patch } },
  }
  const fallback = require
  new Function('require', 'exports', 'module', 'process', code)(id => (id in dependencies ? dependencies[id] : fallback(id)), module.exports, module, process)
  return {
    api: module.exports,
    home,
    logs,
    dialogs,
    patches,
    window,
    entry: join(home, '.local', 'share', 'applications', 'monkeyai.desktop'),
    icon: size => join(home, '.local', 'share', 'icons', 'hicolor', `${size}x${size}`, 'apps', 'monkeyai.png'),
    writeEntry: contents => {
      mkdirSync(join(home, '.local', 'share', 'applications'), { recursive: true })
      writeFileSync(join(home, '.local', 'share', 'applications', 'monkeyai.desktop'), contents)
    },
    run: (command, args) => commands.push([command, args]),
    commands,
  }
}

const waylandAppImage = { XDG_SESSION_TYPE: 'wayland', APPIMAGE: '/home/u/Downloads/MonkeyAI.AppImage' }

test('只有 Linux + Wayland + AppImage 才需要用户级菜单入口', () => {
  const { api } = fixture()
  assert.equal(api.needsDesktopEntry('linux', waylandAppImage), true)
  assert.equal(api.needsDesktopEntry('linux', { ...waylandAppImage, XDG_SESSION_TYPE: 'x11' }), false)
  assert.equal(api.needsDesktopEntry('linux', { WAYLAND_DISPLAY: 'wayland-0' }), false, '不是 AppImage 就不需要')
  assert.equal(api.needsDesktopEntry('darwin', waylandAppImage), false)
  assert.equal(api.needsDesktopEntry('win32', waylandAppImage), false)
  assert.equal(api.needsDesktopEntry('linux', { APPIMAGE: '/a.AppImage', WAYLAND_DISPLAY: 'wayland-0' }), true, 'XDG_SESSION_TYPE 缺失时以 WAYLAND_DISPLAY 兜底')
})

test('XDG_DATA_HOME 只接受绝对路径，状态跟随目标文件是否存在', () => {
  const { api, home } = fixture()
  assert.equal(api.desktopEntryPath({ XDG_DATA_HOME: 'relative/dir' }, home), join(home, '.local', 'share', 'applications', 'monkeyai.desktop'))
  assert.equal(api.desktopEntryPath({ XDG_DATA_HOME: join(home, 'data') }, home), join(home, 'data', 'applications', 'monkeyai.desktop'))

  const status = api.linuxDesktopEntryStatus(waylandAppImage, 'linux', home)
  assert.equal(status.applicable, true)
  assert.equal(status.installed, false)
  assert.equal(status.current, false)
  assert.equal(status.path, join(home, '.local', 'share', 'applications', 'monkeyai.desktop'))
  assert.equal(api.linuxDesktopEntryStatus({ ...waylandAppImage, XDG_SESSION_TYPE: 'x11' }, 'linux', home).applicable, false)
})

test('.desktop 与 electron-builder 给 deb 装的那份同名同图标同 WM_CLASS，Comment 带中文', () => {
  const { api } = fixture()
  const contents = api.desktopEntryContents('/home/u/My Apps/MonkeyAI.AppImage')
  assert.match(contents, /^\[Desktop Entry\]\n/)
  assert.match(contents, /\nIcon=monkeyai\n/)
  assert.match(contents, /\nStartupWMClass=monkeyai\n/)
  assert.match(contents, /\nComment=MonkeyAI - Enterprise AI Workbench\n/, '默认 Comment 是英文品牌名')
  assert.match(contents, /\nComment\[zh_CN\]=百智办公 · 企业 AI 办公工作台\n/, '中文按 XDG 的本地化键单独给一份')
  assert.match(contents, /\nExec="\/home\/u\/My Apps\/MonkeyAI\.AppImage" %U\n/, '带空格的路径要加引号')
  assert.match(contents, /\nMimeType=x-scheme-handler\/monkeyai;\n/)

  const yaml = require('js-yaml')
  const config = yaml.load(readFileSync(new URL('../electron-builder.yml', import.meta.url), 'utf8'))
  assert.equal(config.linux.executableName, 'monkeyai', '可执行文件名 / .desktop 文件名与 WM_CLASS 对齐')
  assert.equal(config.linux.syncDesktopName, true)
})

test('从已有入口里读回 Exec，引号、无引号和读不出来三种情况', () => {
  const { api } = fixture()
  assert.equal(api.desktopEntryExecutable(api.desktopEntryContents('/home/u/My Apps/MonkeyAI.AppImage')), '/home/u/My Apps/MonkeyAI.AppImage')
  assert.equal(api.desktopEntryExecutable('[Desktop Entry]\nExec=/opt/MonkeyAI/monkeyai %U\n'), '/opt/MonkeyAI/monkeyai')
  assert.equal(api.desktopEntryExecutable('[Desktop Entry]\nName=MonkeyAI\n'), null)
  assert.equal(api.desktopEntryExecutable('[Desktop Entry]\nExec=\n'), null)
  assert.equal(api.desktopEntryExecutable('[Desktop Entry]\nExec="unterminated\n'), null)
})

test('入口存在但指向别的 AppImage 时，current 为 false', () => {
  const f = fixture({ env: waylandAppImage })
  f.writeEntry(f.api.desktopEntryContents('/home/u/Downloads/MonkeyAI-26.1011.1-linux-x86_64.AppImage'))
  const stale = f.api.linuxDesktopEntryStatus(waylandAppImage, 'linux', f.home)
  assert.equal(stale.installed, true)
  assert.equal(stale.current, false, '旧版本 AppImage 的入口要点出来更新')

  f.writeEntry(f.api.desktopEntryContents(waylandAppImage.APPIMAGE))
  const fresh = f.api.linuxDesktopEntryStatus(waylandAppImage, 'linux', f.home)
  assert.equal(fresh.installed, true)
  assert.equal(fresh.current, true)
})

test('安装写入入口与各档图标，并刷新桌面与图标缓存', async () => {
  const f = fixture({ env: waylandAppImage })
  const appImage = waylandAppImage.APPIMAGE
  const status = await f.api.installLinuxDesktopEntry(f.run)
  assert.equal(status.installed, true)
  assert.equal(status.path, f.entry)
  assert.equal(readFileSync(f.entry, 'utf8'), f.api.desktopEntryContents(appImage))
  for (const size of [16, 32, 64, 256, 1024]) {
    assert.equal(existsSync(f.icon(size)), true, `缺 ${size} 档图标`)
    assert.equal(readFileSync(f.icon(size), 'utf8'), `png-${size}`)
  }
  assert.deepEqual(f.commands.map(([command]) => command), ['update-desktop-database', 'gtk-update-icon-cache'])
})

test('源图缺失时仍写入口，只记一条告警；不适用平台拒绝安装', async () => {
  const broken = fixture({ env: waylandAppImage, iconEmpty: true })
  await broken.api.installLinuxDesktopEntry(broken.run)
  assert.equal(existsSync(broken.entry), true)
  assert.equal(broken.logs.filter(([level]) => level === 'warn').length, 1)

  const x11 = fixture({ env: { ...waylandAppImage, XDG_SESSION_TYPE: 'x11' } })
  await assert.rejects(() => x11.api.installLinuxDesktopEntry(x11.run), /desktop_entry_unavailable/)
  assert.equal(existsSync(x11.entry), false)
})

test('启动提示：缺入口时问创建，指向旧 AppImage 时问更新，稍后可记住不再提示', async () => {
  const created = fixture({ env: waylandAppImage, dialogResponse: { response: 0, checkboxChecked: true } })
  await created.api.promptLinuxDesktopEntry(created.window, 'zh-CN', { env: waylandAppImage, run: created.run })
  assert.equal(created.dialogs.length, 1)
  assert.deepEqual(created.dialogs[0].buttons, ['创建', '稍后'])
  assert.equal(created.dialogs[0].checkboxLabel, '不再提示')
  assert.equal(existsSync(created.entry), true, '选“创建”直接装')
  assert.deepEqual(created.patches, [], '选了创建就不该再记“不再提示”')

  // 入口还指着上一版：这次问的是更新，确认后 Exec 换成当前 AppImage
  const stale = fixture({ env: waylandAppImage, dialogResponse: { response: 0, checkboxChecked: false } })
  stale.writeEntry(stale.api.desktopEntryContents('/home/u/Downloads/MonkeyAI-26.1011.1-linux-x86_64.AppImage'))
  await stale.api.promptLinuxDesktopEntry(stale.window, 'zh-CN', { env: waylandAppImage, run: stale.run })
  assert.equal(stale.dialogs.length, 1)
  assert.deepEqual(stale.dialogs[0].buttons, ['更新', '稍后'])
  assert.match(stale.dialogs[0].message, /更新/)
  assert.equal(readFileSync(stale.entry, 'utf8'), stale.api.desktopEntryContents(waylandAppImage.APPIMAGE))

  const later = fixture({ env: waylandAppImage, dialogResponse: { response: 1, checkboxChecked: true } })
  await later.api.promptLinuxDesktopEntry(later.window, 'en-US', { env: waylandAppImage, run: later.run })
  assert.equal(later.dialogs[0].buttons[0], 'Create')
  assert.deepEqual(later.patches, [{ linuxDesktopEntryDismissed: waylandAppImage.APPIMAGE }], '记的是具体那份可执行文件')
  assert.equal(existsSync(later.entry), false)

  // 勾过“不再提示”的是这一份 AppImage；换一份新的仍然要问
  const dismissed = fixture({ env: waylandAppImage, prefs: { linuxDesktopEntryDismissed: waylandAppImage.APPIMAGE } })
  await dismissed.api.promptLinuxDesktopEntry(dismissed.window, 'zh-CN', { env: waylandAppImage, run: dismissed.run })
  assert.equal(dismissed.dialogs.length, 0)

  const other = { XDG_SESSION_TYPE: 'wayland', APPIMAGE: '/home/u/Downloads/MonkeyAI-26.1013.1-linux-x86_64.AppImage' }
  const upgraded = fixture({ env: other, prefs: { linuxDesktopEntryDismissed: waylandAppImage.APPIMAGE } })
  await upgraded.api.promptLinuxDesktopEntry(upgraded.window, 'zh-CN', { env: other, run: upgraded.run })
  assert.equal(upgraded.dialogs.length, 1, '换了 AppImage 就是新情况，之前的“不再提示”不适用')

  const x11 = fixture({ env: { ...waylandAppImage, XDG_SESSION_TYPE: 'x11' } })
  await x11.api.promptLinuxDesktopEntry(x11.window, 'zh-CN', { env: { ...waylandAppImage, XDG_SESSION_TYPE: 'x11' }, run: x11.run })
  assert.equal(x11.dialogs.length, 0)

  const installed = fixture({ env: waylandAppImage })
  await installed.api.installLinuxDesktopEntry(installed.run)
  await installed.api.promptLinuxDesktopEntry(installed.window, 'zh-CN', { env: waylandAppImage, run: installed.run })
  assert.equal(installed.dialogs.length, 0, '入口已经指向当前 AppImage 就不再问')
})
