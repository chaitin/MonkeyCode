/**
 * [INPUT]: 依赖 desktop-entry、安装包入口配置、Electron 与 os 替身、临时 XDG 数据目录。
 * [OUTPUT]: 验证入口检测、十语简介与旧入口迁移、原子写入、链接目标解析与原生提示开关。
 * [POS]: Linux Wayland 图标来源回归；不改写本机真实的用户目录。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
import { after, test } from 'node:test'
import assert from 'node:assert/strict'
import { createRequire } from 'node:module'
import { chmodSync, existsSync, fsyncSync, lstatSync, mkdirSync, mkdtempSync, readlinkSync, readdirSync, readFileSync, renameSync, rmSync, statSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join, relative } from 'node:path'

const require = createRequire(import.meta.url)
const ts = require('typescript')
const source = readFileSync(new URL('../src/main/desktop-entry.ts', import.meta.url), 'utf8')
const code = ts.transpileModule(source, { compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 } }).outputText

// 源图是 1024 的 icon.png：测试里用替身，resize 只记录请求的尺寸，不做真实像素运算。
// process 与 node:os 都换成替身，所有写入都落在临时目录。
function fixture({ env = {}, platform = 'linux', iconEmpty = false, prefs = {}, dialogResponse = { response: 1, checkboxChecked: false }, fs = {} } = {}) {
  const home = mkdtempSync(join(tmpdir(), 'monkeyai-desktop-entry-'))
  after(() => rmSync(home, { recursive: true, force: true }))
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
    // 个别用例替换 fs 的单个函数模拟读写失败，其余走真实文件系统
    'node:fs': { ...require('node:fs'), ...fs },
    '@monkeyai/protocol': require('@monkeyai/protocol'),
    '../../resources/linux-desktop-entry.json': require('../resources/linux-desktop-entry.json'),
    './paths': { resourcesDir: '/resources' },
    './locale': { oemBrand: () => ({
      id: 'default',
      names: { 'zh-CN': '百智办公', 'en-US': 'MonkeyAI' },
      tagline: { zh: '企业级 AI 办公工作台', en: 'Enterprise AI Workspace' },
      comment: { zh: '企业 AI 办公工作台', en: 'Enterprise AI Workbench' },
    }) },
    './logging': { writeLog: (...args) => logs.push(args) },
    './prefs': { readPrefs: () => prefs, writePrefsPatch: patch => { patches.push(patch); prefs = { ...prefs, ...patch }; return prefs } },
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

test('.desktop 与 electron-builder 给 deb 装的那份同名同图标同 WM_CLASS，系统可选十语简介', () => {
  const { api } = fixture()
  const contents = api.desktopEntryContents('/home/u/My Apps/MonkeyAI.AppImage')
  assert.match(contents, /^\[Desktop Entry\]\n/)
  assert.match(contents, /\nIcon=monkeyai\n/)
  assert.match(contents, /\nStartupWMClass=monkeyai\n/)
  assert.match(contents, /\nComment=Chat with AI, work with files, and automate tasks\n/)
  for (const language of ['zh', 'zh_HK', 'zh_MO', 'zh_TW', 'ja', 'ko', 'es', 'fr', 'de', 'ru', 'ar']) {
    assert.ok(contents.includes(`\nComment[${language}]=`), language)
  }
  assert.match(contents, /\nName=MonkeyAI\nName\[zh\]=百智办公\n/, '中文桌面显示中文名（Name[zh] 覆盖简繁），英文名仍是默认 Name')
  assert.match(contents, /\nExec="\/home\/u\/My Apps\/MonkeyAI\.AppImage" %U\n/, '带空格的路径要加引号')
  assert.match(contents, /\nMimeType=x-scheme-handler\/monkeyai;\n/)

  const yaml = require('js-yaml')
  const config = yaml.load(readFileSync(new URL('../electron-builder.yml', import.meta.url), 'utf8'))
  assert.equal(config.linux.executableName, 'monkeyai', '可执行文件名 / .desktop 文件名与 WM_CLASS 对齐')
  assert.equal(config.linux.syncDesktopName, true)
  const packaged = JSON.parse(readFileSync(new URL('../' + config.extends, import.meta.url), 'utf8')).linux
  assert.ok(contents.includes(`\nComment=${packaged.description}\n`))
  for (const [key, value] of Object.entries(packaged.desktop.entry)) assert.ok(contents.includes(`\n${key}=${value}\n`))
})

test('确认需要时把 --password-store 写进 Exec，并能从入口读回', async () => {
  const { api } = fixture()
  const withSwitch = api.desktopEntryContents('/home/u/My Apps/MonkeyAI.AppImage', 'gnome-libsecret')
  assert.match(withSwitch, /\nExec="\/home\/u\/My Apps\/MonkeyAI\.AppImage" --password-store=gnome-libsecret %U\n/, '只加在 %U 之前，路径仍然加引号')
  assert.equal(api.readDesktopEntryPasswordStore(withSwitch), 'gnome-libsecret')
  assert.equal(api.readDesktopEntryPasswordStore(api.desktopEntryContents('/a.AppImage')), null, '不需要时保持原样')
  assert.equal(api.readDesktopEntryPasswordStore('[Desktop Entry]\nExec=/opt/monkeyai --password-store=kwallet6 %U\n'), 'kwallet6')
  assert.equal(api.readDesktopEntryPasswordStore('[Desktop Entry]\nName=MonkeyAI\n'), null)

  const f = fixture({ env: waylandAppImage })
  await f.api.installLinuxDesktopEntry(f.run, 'kwallet6')
  assert.match(readFileSync(f.entry, 'utf8'), /--password-store=kwallet6/)
})

test('需要的后端参数缺失或不同时，入口要被当成待更新，装好后不再提示', async () => {
  const f = fixture({ env: waylandAppImage, dialogResponse: { response: 0, checkboxChecked: false } })
  f.writeEntry(f.api.desktopEntryContents(waylandAppImage.APPIMAGE))
  assert.equal(f.api.linuxDesktopEntryStatus(waylandAppImage, 'linux', f.home).current, true, '没有需求时旧入口照常有效')
  assert.equal(f.api.linuxDesktopEntryStatus(waylandAppImage, 'linux', f.home, 'gnome-libsecret').current, false, '缺参数时从菜单打开仍拿不到安全存储')

  await f.api.promptLinuxDesktopEntry(f.window, 'zh-CN', { env: waylandAppImage, run: f.run, passwordStore: 'gnome-libsecret' })
  assert.equal(f.dialogs.length, 1)
  assert.deepEqual(f.dialogs[0].buttons, ['更新', '稍后'])
  assert.equal(readFileSync(f.entry, 'utf8'), f.api.desktopEntryContents(waylandAppImage.APPIMAGE, 'gnome-libsecret'))
  assert.equal(f.api.linuxDesktopEntryStatus(waylandAppImage, 'linux', f.home, 'gnome-libsecret').current, true)
  assert.equal(f.api.linuxDesktopEntryStatus(waylandAppImage, 'linux', f.home).current, true, '入口带了可用后端，本次不需要也不反复提示')
  assert.equal(f.api.linuxDesktopEntryStatus(waylandAppImage, 'linux', f.home, 'kwallet6').current, false, '和当前需要的不一致仍要更新')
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
  for (const size of [16, 32, 64, 256]) {
    assert.equal(existsSync(f.icon(size)), true, `缺 ${size} 档图标`)
    assert.equal(readFileSync(f.icon(size), 'utf8'), `png-${size}`)
  }
  assert.deepEqual(f.commands.map(([command]) => command), ['update-desktop-database', 'gtk-update-icon-cache'])
  assert.equal(existsSync(f.icon(512)), false, '512 档已去掉')
  assert.equal(existsSync(f.icon(1024)), false, '1024 档已去掉')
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

test('入口已指向当前 AppImage 但缺中文名时，启动时静默补一行：不弹窗、不改 Exec，只补一次', async () => {
  const f = fixture({ env: waylandAppImage })
  const legacy = f.api.desktopEntryContents(waylandAppImage.APPIMAGE).replace('Name[zh]=百智办公\n', '')
  assert.doesNotMatch(legacy, /Name\[zh\]/)
  f.writeEntry(legacy)
  await f.api.promptLinuxDesktopEntry(f.window, 'zh-CN', { env: waylandAppImage, run: f.run })
  assert.equal(f.dialogs.length, 0, '入口是当前的，不该弹窗')
  assert.equal(readFileSync(f.entry, 'utf8'), f.api.desktopEntryContents(waylandAppImage.APPIMAGE))
  assert.deepEqual(f.commands.map(([command]) => command), ['update-desktop-database'])
  assert.deepEqual(f.patches, [{ linuxDesktopEntryLocalized: 2 }], '补过记在 prefs 里')
  assert.deepEqual(readdirSync(dirname(f.entry)), ['monkeyai.desktop'], '原子替换后不留临时文件')

  // 记过「补过」就不再看文件：用户删掉中文名是有意的，不加回
  const removed = fixture({ env: waylandAppImage, prefs: { linuxDesktopEntryLocalized: true } })
  removed.writeEntry(legacy)
  await removed.api.promptLinuxDesktopEntry(removed.window, 'zh-CN', { env: waylandAppImage, run: removed.run })
  assert.equal(readFileSync(removed.entry, 'utf8'), legacy)
  assert.deepEqual(removed.commands, [])
  assert.deepEqual(removed.patches, [{ linuxDesktopEntryLocalized: 2 }])
})

test('从只补过中文名的版本升级时，保留用户编辑并仅迁移产品简介', async () => {
  const f = fixture({ env: waylandAppImage, prefs: { linuxDesktopEntryLocalized: true } })
  const before = ['[Desktop Entry]', 'Comment=MonkeyAI - Enterprise AI Workbench', 'Comment[ja] = 私の説明',
    'Comment[zh_CN]=百智办公 · 企业 AI 办公工作台', 'Name=My AI', 'Exec="' + waylandAppImage.APPIMAGE + '" --custom %U',
    '[Desktop Action edit]', 'Name=Edit', 'Comment[ru]=Моя команда', ''].join('\r\n')
  f.writeEntry(before)
  await f.api.promptLinuxDesktopEntry(f.window, 'ar', { env: waylandAppImage, run: f.run })
  const after = readFileSync(f.entry, 'utf8')
  assert.doesNotMatch(after, /Name\[zh\]|Enterprise AI Workbench|企业 AI 办公工作台/)
  assert.ok(after.includes('Comment[ja] = 私の説明\r\n'))
  assert.match(after, /Comment\[zh_CN\]=与 AI 对话/)
  assert.match(after, /Comment\[ar\]=تحدّث/)
  assert.ok(after.endsWith(before.slice(before.indexOf('Name=My AI'))))
  assert.ok(!after.replaceAll('\r\n', '').includes('\n'))
  assert.deepEqual(f.patches, [{ linuxDesktopEntryLocalized: 2 }])
  const customized = before.replace('MonkeyAI - Enterprise AI Workbench', 'My workspace')
  assert.equal(f.api.localizedDesktopEntry(customized, false), customized)
  f.writeEntry(customized)
  await f.api.promptLinuxDesktopEntry(f.window, 'fr-FR', { env: waylandAppImage, run: f.run })
  assert.equal(readFileSync(f.entry, 'utf8'), customized)
})

test('补中文名只认 [Desktop Entry] 主组：规范允许的写法都认，认不出的文件不动', () => {
  const { api } = fixture()
  assert.equal(api.localizedDesktopEntry('[Desktop Entry]\nName=MonkeyAI\nExec="/home/u/.local/bin/monkeyai" %U\n'), '[Desktop Entry]\nName=MonkeyAI\nName[zh]=百智办公\nExec="/home/u/.local/bin/monkeyai" %U\n', '用户改成软链接的 Exec 原样保留')
  assert.equal(api.localizedDesktopEntry('#!/usr/bin/env xdg-open\n[Desktop Entry]\nName = MonkeyAI\nExec=x\n'), '#!/usr/bin/env xdg-open\n[Desktop Entry]\nName = MonkeyAI\nName[zh]=百智办公\nExec=x\n', '首行注释和等号两边的空格都按规范认')
  assert.equal(api.localizedDesktopEntry('[Desktop Entry]\nExec=x\n[Desktop Action new]\nName=New\n'), '[Desktop Entry]\nName[zh]=百智办公\nExec=x\n[Desktop Action new]\nName=New\n', '主组没有 Name 就补在组标题后，不碰 Action 组')
  assert.equal(api.localizedDesktopEntry('[Desktop Entry]\nName[zh] = 自定义\n'), '[Desktop Entry]\nName[zh] = 自定义\n', '已有中文名不重复')
  assert.equal(api.localizedDesktopEntry('[Desktop Entry]\nName=MonkeyAI\nExec=x\n[Desktop Action new]\nName=New\nName[zh]=新建\n'), '[Desktop Entry]\nName=MonkeyAI\nName[zh]=百智办公\nExec=x\n[Desktop Action new]\nName=New\nName[zh]=新建\n', 'Action 组里的中文名不算主组已有')
  assert.equal(api.localizedDesktopEntry('Name=MonkeyAI\n'), 'Name=MonkeyAI\n', '没有主组标题的文件不动')
})

test('补中文名写失败时不记「补过」，下次启动再试', async () => {
  const f = fixture({ env: waylandAppImage, fs: { writeFileSync: () => { throw new Error('EACCES: permission denied') } } })
  const legacy = f.api.desktopEntryContents(waylandAppImage.APPIMAGE).replace('Name[zh]=百智办公\n', '')
  f.writeEntry(legacy)
  await f.api.promptLinuxDesktopEntry(f.window, 'zh-CN', { env: waylandAppImage, run: f.run })
  assert.equal(readFileSync(f.entry, 'utf8'), legacy)
  assert.deepEqual(f.patches, [], '失败不算补过')
  assert.deepEqual(f.commands, [])
  assert.equal(f.logs.filter(([level]) => level === 'warn').length, 1)
})

test('补中文名写到一半失败时原入口原样保留、不留临时文件，下次启动再试', async () => {
  // 直接覆盖会先截断原文件；这里模拟磁盘满 / 文件过大：临时文件只写进一部分就报错
  const partial = (path, data) => { writeFileSync(path, String(data).slice(0, 24)); throw new Error('EFBIG: file too large') }
  const f = fixture({ env: waylandAppImage, fs: { writeFileSync: partial } })
  const legacy = f.api.desktopEntryContents(waylandAppImage.APPIMAGE).replace('Name[zh]=百智办公\n', '')
  f.writeEntry(legacy)
  await f.api.promptLinuxDesktopEntry(f.window, 'zh-CN', { env: waylandAppImage, run: f.run })
  assert.equal(readFileSync(f.entry, 'utf8'), legacy, '原文件没有被截断')
  assert.deepEqual(readdirSync(dirname(f.entry)), ['monkeyai.desktop'], '失败的临时文件已清掉')
  assert.equal(f.api.linuxDesktopEntryStatus(waylandAppImage, 'linux', f.home).current, true, '入口仍然可用，不会被当成未安装')
  assert.deepEqual(f.patches, [], '失败不算补过')
  assert.equal(f.logs.filter(([level]) => level === 'warn').length, 1)

  // 创建 / 更新入口走同一条原子路径：半截失败同样保留旧入口
  const stale = fixture({ env: waylandAppImage, fs: { writeFileSync: partial } })
  const previous = stale.api.desktopEntryContents('/home/u/Downloads/MonkeyAI-26.1011.1-linux-x86_64.AppImage')
  stale.writeEntry(previous)
  await assert.rejects(() => stale.api.installLinuxDesktopEntry(stale.run), /EFBIG/)
  assert.equal(readFileSync(stale.entry, 'utf8'), previous)
  assert.deepEqual(readdirSync(dirname(stale.entry)), ['monkeyai.desktop'])
})

// Windows 没有 POSIX 权限位，建文件符号链接还要额外权限；这两条只在 POSIX 上跑
const posix = process.platform !== 'win32'

test('补名保留原入口的权限位，收紧 umask 不影响；已有 .tmp 文件原样保留', { skip: !posix }, async () => {
  const previous = process.umask(0o077)
  try {
    const f = fixture({ env: waylandAppImage })
    const legacy = f.api.desktopEntryContents(waylandAppImage.APPIMAGE).replace('Name[zh]=百智办公\n', '')
    f.writeEntry(legacy)
    chmodSync(f.entry, 0o755)
    // 同名文件可能属于其他写入方；本次只清理自己创建的临时文件。
    writeFileSync(`${f.entry}.tmp`, 'stale', { mode: 0o600 })
    chmodSync(`${f.entry}.tmp`, 0o600)
    await f.api.promptLinuxDesktopEntry(f.window, 'zh-CN', { env: waylandAppImage, run: f.run })
    assert.equal(readFileSync(f.entry, 'utf8'), f.api.desktopEntryContents(waylandAppImage.APPIMAGE))
    assert.equal(statSync(f.entry).mode & 0o777, 0o755, '原来可执行的入口替换后仍然可执行')
    assert.equal(readFileSync(`${f.entry}.tmp`, 'utf8'), 'stale')
    assert.equal(statSync(`${f.entry}.tmp`).mode & 0o777, 0o600)
    assert.deepEqual(readdirSync(dirname(f.entry)).sort(), ['monkeyai.desktop', 'monkeyai.desktop.tmp'], '只清理本次临时文件')
  } finally {
    process.umask(previous)
  }
})

test('符号链接托管的入口：启动补名跳过不动；显式创建 / 更新写到链接指向的文件，链接保留', { skip: !posix }, async () => {
  const f = fixture({ env: waylandAppImage })
  const legacy = f.api.desktopEntryContents(waylandAppImage.APPIMAGE).replace('Name[zh]=百智办公\n', '')
  const source = join(f.home, 'dotfiles', 'monkeyai.desktop')
  mkdirSync(dirname(source), { recursive: true })
  writeFileSync(source, legacy)
  mkdirSync(dirname(f.entry), { recursive: true })
  symlinkSync(source, f.entry)
  await f.api.promptLinuxDesktopEntry(f.window, 'zh-CN', { env: waylandAppImage, run: f.run })
  assert.equal(f.dialogs.length, 0)
  assert.equal(readFileSync(source, 'utf8'), legacy, '用户维护的源文件不动')
  assert.ok(lstatSync(f.entry).isSymbolicLink(), '链接本身保留')
  assert.deepEqual(f.patches, [], '跳过不算补过')
  assert.deepEqual(f.commands, [])

  await f.api.installLinuxDesktopEntry(f.run)
  assert.ok(lstatSync(f.entry).isSymbolicLink(), '显式更新也保留链接')
  assert.equal(readFileSync(source, 'utf8'), f.api.desktopEntryContents(waylandAppImage.APPIMAGE), '内容写到链接指向的文件')
  assert.deepEqual(readdirSync(dirname(source)), ['monkeyai.desktop'], '不留临时文件')
})

test('悬空符号链接：显式创建入口时按链接指向创建目标文件，链接保留', { skip: !posix }, async () => {
  const f = fixture({ env: waylandAppImage })
  const source = join(f.home, 'dotfiles', 'monkeyai.desktop')
  mkdirSync(dirname(source), { recursive: true })
  mkdirSync(dirname(f.entry), { recursive: true })
  symlinkSync(source, f.entry)
  assert.equal(f.api.linuxDesktopEntryStatus(waylandAppImage, 'linux', f.home).installed, false, '悬空链接算没有入口')
  await f.api.installLinuxDesktopEntry(f.run)
  assert.ok(lstatSync(f.entry).isSymbolicLink(), '链接本身保留，不被普通文件替换')
  assert.equal(readFileSync(source, 'utf8'), f.api.desktopEntryContents(waylandAppImage.APPIMAGE), '目标文件按链接指向创建')
  assert.deepEqual(readdirSync(dirname(source)), ['monkeyai.desktop'], '不留临时文件')
})

test('多跳悬空链接：顺着链走到头创建目标，中间链接都保留；循环链接报错且原状不动', { skip: !posix }, async () => {
  const f = fixture({ env: waylandAppImage })
  const middle = join(f.home, 'dotfiles', 'middle.desktop')
  const final = join(f.home, 'dotfiles', 'final.desktop')
  mkdirSync(dirname(middle), { recursive: true })
  mkdirSync(dirname(f.entry), { recursive: true })
  symlinkSync(final, middle)
  symlinkSync(middle, f.entry)
  await f.api.installLinuxDesktopEntry(f.run)
  assert.ok(lstatSync(f.entry).isSymbolicLink() && lstatSync(middle).isSymbolicLink(), '两级链接都保留')
  assert.equal(readFileSync(final, 'utf8'), f.api.desktopEntryContents(waylandAppImage.APPIMAGE), '目标在链的尽头创建')
  assert.deepEqual(readdirSync(dirname(final)).sort(), ['final.desktop', 'middle.desktop'])

  for (const [name, link] of [['自循环', entry => symlinkSync(entry, entry)], ['互相指', (entry, home) => { const other = join(home, 'other.desktop'); symlinkSync(other, entry); symlinkSync(entry, other) }]]) {
    const loop = fixture({ env: waylandAppImage })
    mkdirSync(dirname(loop.entry), { recursive: true })
    link(loop.entry, loop.home)
    await assert.rejects(() => loop.api.installLinuxDesktopEntry(loop.run), /symlink loop/, name)
    assert.ok(lstatSync(loop.entry).isSymbolicLink(), `${name}：链接保留`)
    assert.deepEqual(readdirSync(dirname(loop.entry)), ['monkeyai.desktop'], `${name}：不留临时文件`)
  }
})

test('入口目录本身是链接、入口链接目标带 ..：按真实目录解析，不写到字符串折叠出的无关文件', { skip: !posix }, async () => {
  // applications → data/apps；applications/monkeyai.desktop → ../entries/monkeyai.desktop
  // 真实目标是 data/entries/monkeyai.desktop；按表面路径折叠会算到 .local/share/entries/monkeyai.desktop
  for (const dangling of [false, true]) {
    const f = fixture({ env: waylandAppImage })
    const data = join(f.home, 'data')
    const decoy = join(f.home, '.local', 'share', 'entries', 'monkeyai.desktop')
    const real = join(data, 'entries', 'monkeyai.desktop')
    mkdirSync(join(data, 'apps'), { recursive: true })
    mkdirSync(dirname(real), { recursive: true })
    mkdirSync(dirname(decoy), { recursive: true })
    symlinkSync(join(data, 'apps'), dirname(f.entry))
    symlinkSync('../entries/monkeyai.desktop', join(data, 'apps', 'monkeyai.desktop'))
    writeFileSync(decoy, 'DECOY')
    if (!dangling) writeFileSync(real, 'REAL')
    await f.api.installLinuxDesktopEntry(f.run)
    assert.equal(readFileSync(real, 'utf8'), f.api.desktopEntryContents(waylandAppImage.APPIMAGE), `${dangling ? '悬空' : '现存'}目标：写到真实目标`)
    assert.equal(readFileSync(decoy, 'utf8'), 'DECOY', '无关文件不动')
    assert.ok(lstatSync(join(data, 'apps', 'monkeyai.desktop')).isSymbolicLink(), '入口链接保留')
    assert.deepEqual(readdirSync(dirname(real)), ['monkeyai.desktop'], '不留临时文件')
  }
})

test('链接目标内部的目录链接和 .. 按文件系统解析，绝对 / 相对及多跳悬空链都不覆盖无关文件', { skip: !posix }, async () => {
  for (const dangling of [false, true]) for (const absolute of [false, true]) for (const chained of [false, true]) {
    const f = fixture({ env: waylandAppImage })
    const directory = join(f.home, 'targets')
    const real = join(directory, 'real', 'monkeyai.desktop')
    const decoy = join(directory, 'monkeyai.desktop')
    const link = chained ? join(directory, 'middle.desktop') : f.entry
    mkdirSync(join(directory, 'real', 'nested'), { recursive: true })
    mkdirSync(dirname(f.entry), { recursive: true })
    symlinkSync('real/nested', join(directory, 'alias'))
    const prefix = absolute ? directory : relative(dirname(link), directory)
    // 目标中的 alias/.. 必须原样保留；path.join 会在访问文件系统前折叠它。
    symlinkSync(`${prefix ? `${prefix}/` : ''}alias/../monkeyai.desktop`, link)
    if (chained) symlinkSync(link, f.entry)
    writeFileSync(decoy, 'DECOY')
    if (!dangling) writeFileSync(real, 'REAL')

    await f.api.installLinuxDesktopEntry(f.run)
    const scenario = `${dangling ? '悬空' : '现存'} / ${absolute ? '绝对' : '相对'} / ${chained ? '多跳' : '单跳'}`
    assert.equal(readFileSync(real, 'utf8'), f.api.desktopEntryContents(waylandAppImage.APPIMAGE), scenario)
    assert.equal(readFileSync(decoy, 'utf8'), 'DECOY', `${scenario}：无关文件不动`)
    assert.ok(lstatSync(f.entry).isSymbolicLink() && lstatSync(link).isSymbolicLink(), `${scenario}：链接保留`)
    assert.equal(f.api.linuxDesktopEntryStatus(waylandAppImage, 'linux', f.home).current, true, scenario)
    assert.deepEqual(readdirSync(dirname(real)).sort(), ['monkeyai.desktop', 'nested'], `${scenario}：不留临时文件`)
  }
})

test('链接目标的父路径缺失或不是目录时拒绝写入，不通过折叠 .. 绕过错误', { skip: !posix }, async () => {
  for (const code of ['ENOENT', 'ENOTDIR']) {
    const f = fixture({ env: waylandAppImage })
    const component = join(f.home, 'component')
    const decoy = join(f.home, 'monkeyai.desktop')
    mkdirSync(dirname(f.entry), { recursive: true })
    if (code === 'ENOTDIR') writeFileSync(component, 'NOT A DIRECTORY')
    writeFileSync(decoy, 'DECOY')
    symlinkSync(`${component}/../monkeyai.desktop`, f.entry)
    const entries = readdirSync(f.home).sort()

    await assert.rejects(() => f.api.installLinuxDesktopEntry(f.run), error => error.code === code, code)
    assert.equal(readFileSync(decoy, 'utf8'), 'DECOY')
    assert.ok(lstatSync(f.entry).isSymbolicLink())
    assert.deepEqual(readdirSync(f.home).sort(), entries)
    assert.deepEqual(f.commands, [])
  }
})

test('读取路径或权限失败时保留原错误，不把现存文件当成缺失目标覆盖', async () => {
  for (const method of ['lstatSync', 'statSync']) {
    const failure = Object.assign(new Error(`${method}: permission denied`), { code: 'EACCES' })
    const f = fixture({ env: waylandAppImage, fs: { [method]: () => { throw failure } } })
    f.writeEntry('ORIGINAL')
    await assert.rejects(() => f.api.installLinuxDesktopEntry(f.run), error => error === failure, method)
    assert.equal(readFileSync(f.entry, 'utf8'), 'ORIGINAL')
    assert.deepEqual(readdirSync(dirname(f.entry)), ['monkeyai.desktop'])
    assert.deepEqual(f.commands, [])
  }
})

test('已有 .tmp 链接指向原入口时，半截写入失败也不能截断原入口或删除该链接', { skip: !posix }, async () => {
  const failure = Object.assign(new Error('file too large'), { code: 'EFBIG' })
  const f = fixture({ env: waylandAppImage, fs: { writeFileSync: (fd, contents) => {
    writeFileSync(fd, String(contents).slice(0, 24))
    throw failure
  } } })
  const legacy = f.api.desktopEntryContents(waylandAppImage.APPIMAGE).replace('Name[zh]=百智办公\n', '')
  f.writeEntry(legacy)
  symlinkSync(f.entry, `${f.entry}.tmp`)
  await f.api.promptLinuxDesktopEntry(f.window, 'zh-CN', { env: waylandAppImage, run: f.run })
  assert.equal(readFileSync(f.entry, 'utf8'), legacy)
  assert.ok(lstatSync(`${f.entry}.tmp`).isSymbolicLink())
  assert.equal(readlinkSync(`${f.entry}.tmp`), f.entry)
  assert.deepEqual(readdirSync(dirname(f.entry)).sort(), ['monkeyai.desktop', 'monkeyai.desktop.tmp'])
  assert.deepEqual(f.patches, [])
})

test('写入、同步或重命名失败后保留原入口，恢复后重试成功，成功后不再补写', async () => {
  for (const method of ['writeFileSync', 'fsyncSync', 'renameSync']) {
    let fail = true
    const operation = { writeFileSync, fsyncSync, renameSync }[method]
    const f = fixture({ env: waylandAppImage, fs: { [method]: (...args) => {
      if (fail) throw Object.assign(new Error(`${method} failed`), { code: 'EIO' })
      return operation(...args)
    } } })
    const legacy = f.api.desktopEntryContents(waylandAppImage.APPIMAGE).replace('Name[zh]=百智办公\n', '')
    f.writeEntry(legacy)
    await f.api.promptLinuxDesktopEntry(f.window, 'zh-CN', { env: waylandAppImage, run: f.run })
    assert.equal(readFileSync(f.entry, 'utf8'), legacy, method)
    assert.deepEqual(readdirSync(dirname(f.entry)), ['monkeyai.desktop'], method)
    assert.deepEqual(f.patches, [], method)

    fail = false
    await f.api.promptLinuxDesktopEntry(f.window, 'zh-CN', { env: waylandAppImage, run: f.run })
    assert.equal(readFileSync(f.entry, 'utf8'), f.api.desktopEntryContents(waylandAppImage.APPIMAGE), method)
    assert.deepEqual(f.patches, [{ linuxDesktopEntryLocalized: 2 }], method)
    f.writeEntry(legacy)
    await f.api.promptLinuxDesktopEntry(f.window, 'zh-CN', { env: waylandAppImage, run: f.run })
    assert.equal(readFileSync(f.entry, 'utf8'), legacy, method)
    assert.deepEqual(f.patches, [{ linuxDesktopEntryLocalized: 2 }], method)
  }
})

test('链接指向长文件名时，临时文件名不超过文件系统的单段长度限制', { skip: !posix }, async () => {
  const f = fixture({ env: waylandAppImage })
  const source = join(f.home, `${'x'.repeat(220)}.desktop`)
  mkdirSync(dirname(f.entry), { recursive: true })
  symlinkSync(source, f.entry)
  await f.api.installLinuxDesktopEntry(f.run)
  assert.equal(readFileSync(source, 'utf8'), f.api.desktopEntryContents(waylandAppImage.APPIMAGE))
  assert.ok(lstatSync(f.entry).isSymbolicLink())
  assert.deepEqual(readdirSync(f.home).sort(), ['.local', `${'x'.repeat(220)}.desktop`])
})
