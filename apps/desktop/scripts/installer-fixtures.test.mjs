/**
 * [INPUT]: 依赖仓库内 Windows 夹具的字节内容与 NSIS 指令。
 * [OUTPUT]: 验证 .ps1 是带 BOM 的 UTF-8、没有不生效的 \u 转义，.nsi 的 Quit 前都显式设了退出码，产品名 LangString 覆盖打包的每种语言。
 * [POS]: Windows 夹具的编码与退出码回归；两者都会让 smoke 在 Windows 上以难以定位的方式失败。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readdirSync, readFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { join } from 'node:path'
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

test('产品名 LangString 覆盖 electron-builder 打包的每种语言：中文叫百智办公，其余 MonkeyAI', () => {
  // -WX 下缺任何一种语言的 LangString 都是编译错误；语言表直接取 electron-builder 的，升级它时这里会先红。
  const require = createRequire(import.meta.url)
  const langs = createRequire(require.resolve('electron-builder'))('app-builder-lib/out/util/langs.js')
  const special = { zh_CN: 'SimpChinese', zh_TW: 'TradChinese', nb_NO: 'Norwegian', pt_BR: 'PortugueseBR' }
  const expected = langs.bundledLanguages.map(lang => special[lang] ?? (name => name === 'Spanish' ? 'SpanishInternational' : name)(langs.langIdToName[lang.slice(0, lang.indexOf('_'))])).map(name => name.toUpperCase())
  const source = readFileSync(join(directory, 'windows-installer.nsh'), 'utf8')
  const defined = Object.fromEntries([...source.matchAll(/^\s*LangString monkeyaiName \$\{LANG_([A-Z]+)\} "([^"]+)"$/gm)].map(match => [match[1], match[2]]))
  assert.deepEqual(Object.keys(defined).sort(), [...expected].sort())
  for (const [lang, name] of Object.entries(defined)) assert.equal(name, ['SIMPCHINESE', 'TRADCHINESE'].includes(lang) ? '百智办公' : 'MonkeyAI', lang)
})
