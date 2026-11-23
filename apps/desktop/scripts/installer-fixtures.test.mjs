/**
 * [INPUT]: 读取 Windows 夹具、两版安装文案、共享语言映射、electron-builder 的语言表与 NSIS 模板。
 * [OUTPUT]: 验证 .ps1 是带 BOM 的 UTF-8、没有不生效的 \u 转义，.nsi 的 Quit 前都显式设了退出码，产品名 LangString 覆盖打包的每种语言，
 *           安装扩展挂靠的上游钩子、宏、变量与插入顺序仍在；卸载失败的弹窗、版本核对的约定；核对后只追加安装目录的沙箱读取权限；
 *           两版安装器更新时换临时目录、装完还原。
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
  const rows = [...source.matchAll(/^\s*!insertmacro MonkeyAIWindowsLanguage \$\{LANG_([A-Z]+)\} "([^"]+)" \$\{COPY\}_(\w+)$/gm)]
  const defined = Object.fromEntries(rows.map(match => [match[1], match[2]]))
  assert.deepEqual(Object.keys(defined).sort(), [...expected].sort())
  for (const [lang, name] of Object.entries(defined)) assert.equal(name, ['SIMPCHINESE', 'TRADCHINESE'].includes(lang) ? '${CHINESE_NAME}' : '${ENGLISH_NAME}', lang)
  const localized = { SIMPCHINESE: 'zh', TRADCHINESE: 'tw', JAPANESE: 'ja', KOREAN: 'ko', SPANISHINTERNATIONAL: 'es', FRENCH: 'fr', GERMAN: 'de', RUSSIAN: 'ru', ARABIC: 'ar' }
  for (const [, lang, , locale] of rows) assert.equal(locale, localized[lang] ?? 'en', lang)
  assert.match(source, /LangString monkeyaiName \$\{LANGUAGE\} "\$\{DISPLAY_NAME\}"/)
})

test('标准版更新和 Win7 安装前检查的十语词条覆盖实际弹窗与运行时参数', () => {
  for (const [folder, installer, catalog, prefix] of [
    [directory, 'windows-installer.nsh', 'windows-update-copy.nsh', 'MonkeyAIUpdate'],
    [resolve(directory, '../../desktop-win7/build'), 'installer.nsh', 'prerequisite-copy.nsh', 'MonkeyAICheck'],
  ]) {
    const entry = readFileSync(join(folder, installer), 'utf8')
    const source = readFileSync(join(folder, catalog), 'utf8')
    const used = new Set([...entry.matchAll(/\$\((\w+)\)/g)].map(match => match[1]).filter(key => key.startsWith(prefix)))
    const catalogs = [...source.matchAll(new RegExp(`!macro ${prefix}_(\\w+) LANGUAGE\\n([\\s\\S]*?)!macroend`, 'g'))]
    assert.equal(used.size, prefix === 'MonkeyAIUpdate' ? 16 : 13)
    assert.deepEqual(catalogs.map(match => match[1]).sort(), ['ar', 'de', 'en', 'es', 'fr', 'ja', 'ko', 'ru', 'tw', 'zh'])
    for (const [, locale, lines] of catalogs) {
      const copy = Object.fromEntries([...lines.matchAll(/LangString (\w+) \$\{LANGUAGE\} "([^"]+)"/g)].map(match => [match[1], match[2]]))
      assert.deepEqual(Object.keys(copy).sort(), [...used].sort(), locale)
      if (prefix === 'MonkeyAIUpdate') {
        assert(copy.MonkeyAIUpdateTitle.includes('$(monkeyaiName)'))
        assert(copy.MonkeyAIUpdateStartingText.includes('$(monkeyaiName)'))
        assert(copy.MonkeyAIUpdateIdentityFailedText.includes('$(monkeyaiName)'))
      } else {
        assert(copy.MonkeyAICheckShellFailed.includes('$MonkeyAiPowerShellExit'))
        assert(copy.MonkeyAICheckDllUpdate.includes('KB3063858'))
        assert(copy.MonkeyAICheckShellTimeout.includes('45'))
        assert(copy.MonkeyAICheckShellVersion.includes('2.0'))
      }
    }
  }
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
    // 品牌名优先取 OEM 包装层定义的 MONKEYAI_BRAND_*，未定义时回落到现网字面量；
    // 这里核对两条分支都在，且回落值与现网一致。
    const define = source.match(/!ifdef MONKEYAI_BRAND_EN\s+!insertmacro MonkeyAILangStrings "\$\{MONKEYAI_BRAND_EN\}" "\$\{MONKEYAI_BRAND_ZH\}"/)
    assert.ok(define, `${name} 的 customHeader 必须优先使用 OEM 品牌变量`)
    const call = source.match(/!else\s+!insertmacro MonkeyAILangStrings "([^"]+)" "([^"]+)"/)
    assert.deepEqual(call?.slice(1), [english, chinese], `${name} 的回落名称必须与现网一致`)
    const include = source.match(/!include "\$\{__FILEDIR__\}[\\/]([^"]*windows-branding\.nsh)"/)
    assert.ok(include, `${name} 必须引用共享语言表`)
    // Windows 上的 makensis 要求反斜杠：按任一分隔符拆开再拼，Linux 上也能核对（同 scripts/package.mjs 的预检）
    assert.equal(resolve(dirname(installer), ...include[1].split(/[\\/]/)), join(directory, 'windows-branding.nsh'))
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
  // 更新时换临时目录靠 customInit 读到注册表里的安装目录：它要在 initMultiUser 之后插入
  const init = read('installer.nsi')
  assert.ok(init.indexOf('!insertmacro initMultiUser') >= 0 && init.indexOf('!insertmacro initMultiUser') < init.indexOf('!insertmacro customInit'), 'customInit 在 initMultiUser 之后')
  // 旧版卸载程序由 ExecWait 启动，继承安装器此刻的环境
  assert.match(util, /ExecWait '"\$uninstallerFileNameTemp" \/S \/KEEP_APP_DATA \$0 _\?=\$installationDir' \$R0/)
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


test('安装扩展：卸载程序运行失败才中止并照上游弹窗，期望的 exe 版本从本次构建的 exe 读', () => {
  const extension = readFileSync(join(directory, 'windows-installer.nsh'), 'utf8')
  const check = extension.slice(extension.indexOf('!macro customUnInstallCheck\n'), extension.indexOf('!macroend', extension.indexOf('!macro customUnInstallCheck\n')))
  // 启动不了（被隔离、被删）照上游继续，否则这个目录再也更新、重装、卸载不了；运行后返回非零才中止
  assert.match(check, /\$\{If\} \$5 != "ok"\s+\$\{AndIf\} \$5 != "launch-failed"\s+Call MonkeyAIRestoreUpdateTemp\s+MessageBox/)
  // 与上游一样不带 /SD：静默的后台更新也弹出，带上卸载程序的退出码
  const dialog = check.match(/MessageBox [^\n]+/)[0]
  assert.doesNotMatch(dialog, /\/SD/)
  assert.match(dialog, /\$R0/)
  assert.match(dialog, /\$\(MonkeyAIUpdateUninstallFailedText\)/)
  const copy = readFileSync(join(directory, 'windows-update-copy.nsh'), 'utf8')
  assert.match(copy, /LangString MonkeyAIUpdateUninstallFailedText \$\{LANGUAGE\} "\$\(uninstallFailed\)"/)
  assert.doesNotMatch(check, /\$appExe/)
  assert.match(extension, /!ifdef PRODUCT_FILENAME\s+!define \/redef MONKEYAI_PAYLOAD_ARGS `\$\{MONKEYAI_PAYLOAD_ARGS\} "--exe=\$\{PRODUCT_FILENAME\}\.exe"`/)
  assert.match(extension, /IntOp \$2 \$1 & \$\{MONKEYAI_EXPECTED_VERSION_LS_MASK\}/)
})

test('安装扩展：核对通过后给安装目录追加 S-1-15-2-2 的可继承读取与执行，只追加、失败不挡安装', () => {
  const extension = readFileSync(join(directory, 'windows-installer.nsh'), 'utf8')
  const install = extension.slice(extension.indexOf('!macro customInstall\n'), extension.indexOf('!macroend', extension.indexOf('!macro customInstall\n')))
  // 文件核对通过之后、标记已校验（随后启动应用）之前
  assert.match(install, /Push "identity-verified [^\n]+\n\s+Call MonkeyAIInstallLog\n\s+Call MonkeyAIGrantSandboxAccess\n\s+StrCpy \$MonkeyAIValidated "1"/)
  const start = extension.indexOf('Function MonkeyAIGrantSandboxAccess')
  assert.ok(start > extension.indexOf('!macro customHeader') && start < extension.lastIndexOf('!endif'), '只定义在安装器专用块里')
  const grant = extension.slice(start, extension.indexOf('FunctionEnd', start))
  // 无窗口执行系统目录里的 icacls；不加 /T：可继承条目由系统传播到已有文件，不给每个文件写显式条目
  assert.match(grant, /nsExec::Exec '"\$SYSDIR\\icacls\.exe" "\$INSTDIR" \/grant \*S-1-15-2-2:\(OI\)\(CI\)\(RX\) \/C \/Q'/)
  // 只追加：不重置、不替换、不删除用户目录上已有的条目；失败不中止、不弹窗
  assert.doesNotMatch(grant, /\/reset|\/grant:r|\/remove|\/inheritance|\/T\b|Quit|Abort|MessageBox|SetErrorLevel/)
  assert.match(grant, /Pop \$0\s+Push "sandbox-acl result=\$0"\s+Call MonkeyAIInstallLog\s+ClearErrors/)
})

test('两版安装器更新时换临时目录：初始化时换（提权后的内层实例也经过），所有卸载做完、打开应用之前还原', () => {
  const apps = resolve(directory, '../..')
  const shared = join(directory, 'windows-update-temp.nsh')
  const require = createRequire(import.meta.url)
  const { load } = require('js-yaml')
  for (const name of ['desktop', 'desktop-win7']) {
    const root = join(apps, name)
    const installer = join(root, load(readFileSync(join(root, 'electron-builder.yml'), 'utf8')).nsis.include)
    const source = readFileSync(installer, 'utf8')
    const include = source.match(/!include "\$\{__FILEDIR__\}[\\/]([^"]*windows-update-temp\.nsh)"/)
    assert.ok(include, `${name} 必须引用共享的临时目录脚本`)
    assert.equal(resolve(dirname(installer), ...include[1].split(/[\\/]/)), shared)
    const init = source.slice(source.indexOf('!macro customInit\n'), source.indexOf('!macroend', source.indexOf('!macro customInit\n')))
    assert.match(init, /\$\{If\} \$\{isUpdated\}\s+Call MonkeyAIUpdateTempRedirect/, `${name} 更新时在 customInit 里换`)
    // 安装段在卸载旧版、解压复制之后才插入 customInstall：它的第一件事是还原
    const install = source.slice(source.indexOf('!macro customInstall\n'))
    assert.match(install, /^!macro customInstall\n(?:\s*;[^\n]*\n)*\s*Call MonkeyAI(?:Restore)?UpdateTemp(?:Restore)?\n/, `${name} customInstall 先还原`)
  }
  const temp = readFileSync(shared, 'utf8')
  // 只在安装器里展开：卸载程序用不到，-WX 下没被调用的函数和变量会让编译失败
  assert.match(temp, /^!ifndef MONKEYAI_UPDATE_TEMP_INCLUDED\n!define MONKEYAI_UPDATE_TEMP_INCLUDED\n!ifndef BUILD_UNINSTALLER\n/m)
  // 卷按 GUID 比较（网络位置没有 GUID，克隆盘的 GUID 不同），挪过去的路径不能超过 MAX_PATH
  assert.match(temp, /GetFinalPathNameByHandleW\(p r2, w \.r3, i \$\{NSIS_MAX_STRLEN\}, i r1\)/)
  assert.match(temp, /Push 1\s+Call MonkeyAIFinalPath/)
  assert.match(temp, /!define MONKEYAI_UPDATE_TEMP_RENAME_EXTRA 23\n!define MONKEYAI_UPDATE_TEMP_PATH_LIMIT 259\n!define MONKEYAI_UPDATE_TEMP_DIRECTORY_RESERVE 12\n/)
  // 只收拾 NSIS 自己命名的条目
  assert.match(temp, /FindFirst \$1 \$2 "\$0\\\*\.tmp"/)
  assert.match(temp, /\$\{If\} \$3 == "ns"\s+\$\{OrIf\} \$4 == "~nsu"/)
  // 只给烟测的开关只跳过「同一个卷」这一条
  const forced = temp.match(/!ifndef MONKEYAI_UPDATE_TEMP_FORCE_REDIRECT\n([\s\S]*?)!endif/)
  assert.ok(forced)
  assert.match(forced[1], /skipped reason=same-volume/)
  assert.doesNotMatch(forced[1], /unknown-volume|path-too-long/)
})
