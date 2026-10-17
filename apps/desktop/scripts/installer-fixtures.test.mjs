/**
 * [INPUT]: 依赖 Windows 夹具、两版安装配置、共享品牌宏及 electron-builder 的语言表。
 * [OUTPUT]: 验证 .ps1 是带 BOM 的 UTF-8、没有不生效的 \u 转义，.nsi 的 Quit 前都显式设了退出码，产品名 LangString 覆盖打包的每种语言。
 * [POS]: 两版 Windows 安装器的静态回归；原生编译与安装验证由各自 smoke 提供。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readdirSync, readFileSync } from 'node:fs'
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
