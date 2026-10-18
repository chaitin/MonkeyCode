/**
 * [INPUT]: 依赖 Windows 夹具、两版安装配置、共享品牌宏、electron-builder 的语言表与 NSIS 模板。
 * [OUTPUT]: 验证 .ps1 是带 BOM 的 UTF-8、没有不生效的 \u 转义，.nsi 的 Quit 前都显式设了退出码，产品名 LangString 覆盖打包的每种语言，
 *           安装扩展挂靠的上游钩子、宏、变量与插入顺序仍在；卸载、临时目录还原与版本核对的约定。
 * [POS]: 两版 Windows 安装器的静态回归；原生编译与安装验证由各自 smoke 提供。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { existsSync, readdirSync, readFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

const directory = fileURLToPath(new URL('.', import.meta.url))
const BOM = Buffer.from([0xef, 0xbb, 0xbf])
const fixtures = readdirSync(directory, { recursive: true })
const powershell = fixtures.filter(name => name.endsWith('.ps1'))
// 含生产的安装扩展 windows-installer.nsh：它的 Quit 同样是被 smoke 直接读退出码的。
const nsis = fixtures.filter(name => name.endsWith('.nsi') || name.endsWith('.nsh'))

test('PowerShell 夹具都是带 BOM 的 UTF-8', () => {
  assert.ok(powershell.length > 0, '至少要有一个 .ps1 值得守护')
  for (const name of powershell) {
    const raw = readFileSync(join(directory, name))
    assert.ok(raw.subarray(0, 3).equals(BOM), `${name} 缺少 UTF-8 BOM，Windows PowerShell 5.1 会按系统代码页误读`)
  }
})

test('PowerShell 代码里不使用单引号字符串中的 \\u 转义', () => {
  for (const name of powershell) {
    const offenders = readFileSync(join(directory, name), 'utf8')
      .split('\n')
      .filter(line => !line.trimStart().startsWith('#') && /\\u[0-9a-fA-F]{4}/.test(line))
    // 单引号字符串不解析转义，写 \uXXXX 只会得到字面量、永远匹配不到汉字；带 BOM 后直接写汉字即可。
    assert.deepEqual(offenders, [], `${name} 含不生效的 \\u 转义`)
  }
})

test('NSIS 的 Quit 之前必须显式设置退出码', () => {
  // Quit 在 NSIS 里属于「脚本中止」，不显式设值退出码就是 2（Installation aborted by script），
  // 调用方（smoke）会把它当成安装失败。断言失败路径通常已设 3，容易漏掉的是「正常提前结束」那一条。
  // 只跳过空行与注释：块结构（${EndIf} 等）会换分支，跳过它就会找到别的分支里的 SetErrorLevel 造成假阴性。
  const skipped = line => line === '' || line.startsWith(';')
  assert.ok(nsis.length > 0, '至少要有一个 .nsi 或 .nsh 值得守护')
  for (const name of nsis) {
    const lines = readFileSync(join(directory, name), 'utf8').split('\n').map(line => line.trim())
    lines.forEach((line, index) => {
      if (line !== 'Quit') return
      let previous = index - 1
      while (previous >= 0 && skipped(lines[previous])) previous--
      assert.match(lines[previous] ?? '', /^SetErrorLevel \d+$/, `${name}:${index + 1} 的 Quit 之前必须显式 SetErrorLevel`)
    })
  }
})

test('共享产品名宏覆盖 electron-builder 的全部语言，简繁中文选择中文名', () => {
  // -WX 下缺任何一种语言的 LangString 都是编译错误；语言表直接取 electron-builder 的，升级它时这里会先红。
  const require = createRequire(import.meta.url)
  const langs = createRequire(require.resolve('electron-builder'))('app-builder-lib/out/util/langs.js')
  const special = { zh_CN: 'SimpChinese', zh_TW: 'TradChinese', nb_NO: 'Norwegian', pt_BR: 'PortugueseBR' }
  const expected = langs.bundledLanguages.map(lang => special[lang] ?? (name => name === 'Spanish' ? 'SpanishInternational' : name)(langs.langIdToName[lang.slice(0, lang.indexOf('_'))])).map(name => name.toUpperCase())
  const source = readFileSync(join(directory, 'windows-branding.nsh'), 'utf8')
  const defined = Object.fromEntries([...source.matchAll(/^\s*LangString monkeyaiName \$\{LANG_([A-Z]+)\} "([^"]+)"$/gm)].map(match => [match[1], match[2]]))
  assert.deepEqual(Object.keys(defined).sort(), [...expected].sort())
  for (const [lang, name] of Object.entries(defined)) assert.equal(name, ['SIMPCHINESE', 'TRADCHINESE'].includes(lang) ? '${CHINESE_NAME}' : '${ENGLISH_NAME}', lang)
})

test('两版安装器按语言显示不同名称，快捷方式与卸载条目共用名称，安装标识保持独立', () => {
  const require = createRequire(import.meta.url)
  const { load } = require('js-yaml')
  const apps = resolve(directory, '../..')
  for (const [name, english, chinese, appId, uninstall] of [
    ['desktop', 'MonkeyAI', '百智办公', 'com.chaitin.monkeyai', '$(monkeyaiName) ${version}'],
    ['desktop-win7', 'MonkeyAI Legacy', '百智办公兼容版', 'com.chaitin.monkeyai.win7', '$(monkeyaiName)'],
  ]) {
    const root = join(apps, name)
    const config = load(readFileSync(join(root, 'electron-builder.yml'), 'utf8'))
    const manifest = JSON.parse(readFileSync(join(root, 'package.json'), 'utf8'))
    const installer = join(root, config.nsis.include)
    const source = readFileSync(installer, 'utf8')
    const call = source.match(/!macro customHeader\s+!insertmacro MonkeyAILangStrings "([^"]+)" "([^"]+)"/)
    assert.deepEqual(call?.slice(1), [english, chinese], name)
    const include = source.match(/!include "\$\{__FILEDIR__\}\/([^"]*windows-branding\.nsh)"/)
    assert.ok(include, `${name} 必须引用共享语言表`)
    assert.equal(resolve(dirname(installer), include[1]), join(directory, 'windows-branding.nsh'))
    assert.equal(config.nsis.shortcutName, '$(monkeyaiName)', name)
    assert.equal(config.nsis.uninstallDisplayName, uninstall, name)
    assert.equal(config.productName, english, name)
    assert.equal(manifest.productName, english, name)
    assert.equal(config.appId, appId, name)
    if (name === 'desktop-win7') {
      assert.ok(source.indexOf('!macro customHeader') < source.indexOf('!ifndef BUILD_UNINSTALLER'), '卸载程序也必须定义显示名')
      assert.deepEqual(config.protocols[0].schemes, ['monkeyai-legacy'])
    }
  }
})


test('安装扩展挂靠的上游钩子、宏与变量仍在，安装段的顺序不变', () => {
  // 升级 electron-builder 时这些名字或顺序一变，扩展就会悄悄失效或编译失败；这里先报出来
  const require = createRequire(import.meta.url)
  const builderRequire = createRequire(require.resolve('electron-builder'))
  const templates = join(dirname(builderRequire.resolve('app-builder-lib/package.json')), 'templates', 'nsis')
  const read = name => readFileSync(join(templates, name), 'utf8')
  const running = read('include/allowOnlyOneInstallerInstance.nsh')
  // 定义了 customCheckAppRunning，上游就不再引入 getProcessInfo.nsh、不声明 $pid：扩展自己补，包进来的检查与查杀宏仍要在
  assert.match(running, /!ifmacrondef customCheckAppRunning\s+!include "getProcessInfo\.nsh"\s+Var pid\s+!endif/)
  assert.match(running, /!ifmacrodef customCheckAppRunning\s+!insertmacro customCheckAppRunning\s+!else\s+!insertmacro IS_POWERSHELL_AVAILABLE\s+!insertmacro _CHECK_APP_RUNNING/)
  for (const macro of ['IS_POWERSHELL_AVAILABLE', '_CHECK_APP_RUNNING', 'KILL_PROCESS']) assert.match(running, new RegExp(`!macro ${macro}\\b`))
  const util = read('include/installUtil.nsh')
  assert.match(util, /Var \/GLOBAL rootKey_uninstallResult/)
  assert.match(util, /!ifmacrodef customUnInstallCheck\s+!insertmacro customUnInstallCheck\s+Return/)
  assert.match(util, /!ifmacrodef customUnInstallCheckCurrentUser\s+!insertmacro customUnInstallCheckCurrentUser\s+Return/)
  // 修复时从 $PLUGINSDIR 重解同一个 7z 包
  const extract = read('include/extractAppPackage.nsh')
  assert.match(extract, /Var \/GLOBAL packageArch/)
  assert.match(extract, /File \/oname=\$PLUGINSDIR\\app-64\.\$\{COMPRESSION_METHOD\} "\$\{APP_64\}"/)
  const section = read('installSection.nsh')
  const order = ['!insertmacro CHECK_APP_RUNNING', '!insertmacro uninstallOldVersion SHELL_CONTEXT', '!insertmacro handleUninstallResult SHELL_CONTEXT', '!insertmacro installApplicationFiles', '!insertmacro customInstall'].map(text => [text, section.indexOf(text)])
  for (const [text, index] of order) assert.ok(index >= 0, `installSection.nsh 缺少 ${text}`)
  assert.deepEqual(order.map(([, index]) => index), order.map(([, index]) => index).sort((a, b) => a - b), '进程检查、卸载旧版本、卸载结果、解压复制、customInstall 的顺序')

  const extension = readFileSync(join(directory, 'windows-installer.nsh'), 'utf8')
  assert.match(extension, /^!include "getProcessInfo\.nsh"\r?\nVar pid$/m)
  assert.match(extension, /!system `node "\$\{__FILEDIR__\}\/installer-payload-defines\.mjs"/)
  assert.ok(existsSync(join(directory, 'installer-payload-defines.mjs')))
  // 卸载程序也插入 customCheckAppRunning：定义不能落在只属于安装器的块里，否则卸载程序会重复声明 $pid
  const installerOnly = extension.indexOf('!ifndef BUILD_UNINSTALLER\n!include LogicLib.nsh')
  const blockEnd = extension.indexOf('\n!endif\n', extension.indexOf('!macro customFinishPage'))
  const macro = extension.indexOf('!macro customCheckAppRunning')
  assert.ok(installerOnly >= 0 && blockEnd > installerOnly && macro > blockEnd, 'customCheckAppRunning 在安装器专用块之外')
})


test('安装扩展：卸载程序运行失败才中止，所有卸载做完先还原临时目录，期望的 exe 版本从本次构建的 exe 读', () => {
  const extension = readFileSync(join(directory, 'windows-installer.nsh'), 'utf8')
  const check = extension.slice(extension.indexOf('!macro customUnInstallCheck\n'), extension.indexOf('!macroend', extension.indexOf('!macro customUnInstallCheck\n')))
  // 启动不了（被隔离、被删）照上游继续，否则这个目录再也更新、重装、卸载不了；运行后返回非零才中止
  assert.match(check, /\$\{If\} \$5 != "ok"\s+\$\{AndIf\} \$5 != "launch-failed"\s+MessageBox/)
  assert.doesNotMatch(check, /\$appExe/)
  // 打开应用之前还原：customInstall 的第一件事
  const install = extension.slice(extension.indexOf('!macro customInstall\n'))
  assert.match(install, /^!macro customInstall\n(?:\s*;[^\n]*\n)*\s*Call MonkeyAIRestoreTemp\n/)
  assert.match(extension, /ReadEnvStr \$0 MONKEYAI_RESTORE_TMP/)
  assert.match(extension, /ReadEnvStr \$0 MONKEYAI_RESTORE_TEMP/)
  assert.match(extension, /!ifdef PRODUCT_FILENAME\s+!define \/redef MONKEYAI_PAYLOAD_ARGS `\$\{MONKEYAI_PAYLOAD_ARGS\} "--exe=\$\{PRODUCT_FILENAME\}\.exe"`/)
  assert.match(extension, /IntOp \$2 \$1 & \$\{MONKEYAI_EXPECTED_VERSION_LS_MASK\}/)
})
