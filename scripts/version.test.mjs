/**
 * [INPUT]: 依赖版本规则、版本命令与临时工作区。
 * [OUTPUT]: 验证日期合法性、递增顺序与版本文件写入边界。
 * [POS]: 版本准备回归；无效输入不能修改已有发行版本。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { nextVersion, runVersionCommand, writeDesktopVersions } from './version.mjs'
import { VERSION_TIME_ZONE, calendarDate, compareVersions, dateKey, isValidVersion, parseVersion, versionCodeOf } from './version-format.mjs'

const at = text => new Date(`${text}T12:00:00Z`)

test('release dates follow Asia/Shanghai, not UTC', () => {
  assert.equal(VERSION_TIME_ZONE, 'Asia/Shanghai')
  // 北京时间 10 月 11 日 01:05 发版，UTC 还是 10 日 17:05：版本号必须是 1011
  assert.deepEqual(calendarDate(new Date('2026-10-10T17:05:00Z')), { year: 2026, month: 10, day: 11 })
  assert.equal(dateKey(new Date('2026-10-10T17:05:00Z')), '26.1011')
  assert.equal(dateKey(new Date('2026-10-10T15:59:59Z')), '26.1010')
  assert.equal(dateKey(new Date('2026-12-31T16:00:00Z')), '27.101', '跨年同样按北京时间')
  assert.equal(nextVersion({ current: '26.1010.2', now: new Date('2026-10-10T17:05:00Z') }), '26.1011.1')
})

test('new versions always move forward: automatic dates never go backwards and explicit lower versions are refused', () => {
  // 当前版本写的是更晚的日期（提前准备或时钟不准）：沿用它的日期把序号加一
  assert.equal(nextVersion({ current: '26.1020.1', now: at('2026-10-12') }), '26.1020.2')
  assert.equal(nextVersion({ current: '26.1011.2', now: at('2026-10-11') }), '26.1011.3')
  for (const options of [{ build: '1' }, { argument: '2026-10-09' }, { argument: 'v26.1011.1' }, { argument: 'v26.1011.2' }, { argument: '2026-10-11', build: '2' }]) {
    assert.throws(() => nextVersion({ current: '26.1011.2', now: at('2026-10-11'), ...options }), /不高于当前版本 26\.1011\.2/, JSON.stringify(options))
  }
  assert.equal(nextVersion({ current: '26.1011.2', argument: '2026-10-11', build: '3' }), '26.1011.3')
  assert.equal(nextVersion({ current: 'not-a-version', argument: 'v26.1011.1' }), '26.1011.1', '当前版本不是日期版本时不做比较')
})

test('versions follow the date, bump the daily counter, and accept explicit dates, counters and versions', () => {
  assert.equal(nextVersion({ current: '26.903.4', now: at('2026-09-04') }), '26.904.1')
  assert.equal(nextVersion({ current: '26.904.1', now: at('2026-09-04') }), '26.904.2')
  assert.equal(nextVersion({ current: '26.904.2', now: at('2026-10-04') }), '26.1004.1')
  assert.equal(nextVersion({ current: '0.1.0', now: at('2026-01-01') }), '26.101.1', 'a non-date version starts the counter at 1')
  assert.equal(nextVersion({ current: '26.904.2', argument: '2026-09-04' }), '26.904.3')
  assert.equal(nextVersion({ current: '26.904.2', argument: '2026-09-05', build: '7' }), '26.905.7')
  assert.equal(nextVersion({ current: '26.904.2', argument: 'v26.910.4' }), '26.910.4')
  assert.equal(nextVersion({ current: '26.904.2', argument: '26.910.4' }), '26.910.4')
})

test('versions stay monotonic across months and years under semver comparison', () => {
  const sequence = ['26.101.1', '26.131.9', '26.201.1', '26.930.3', '26.1001.1', '26.1231.2', '27.101.1']
  for (let i = 1; i < sequence.length; i++) assert.equal(compareVersions(sequence[i - 1], sequence[i]), -1, `${sequence[i - 1]} < ${sequence[i]}`)
  assert.equal(compareVersions('26.904.2', 'v26.904.2'), 0)
  assert.equal(compareVersions('26.904.10', '26.904.9'), 1, 'counters compare numerically, not lexically')
})

test('inputs the CI would reject are refused before anything is written', () => {
  for (const argument of ['v26.0904.1', 'v26.904.0', 'v26.904.01', 'v01.904.1', 'v26.904', '26.904.1.2']) {
    assert.throws(() => nextVersion({ current: '26.904.1', argument }), /无法识别的参数/, argument)
  }
  for (const argument of ['v26.231.1', 'v26.229.1', 'v26.1301.1', 'v26.904.65536']) {
    assert.throws(() => nextVersion({ current: '26.904.1', argument }), /版本不像日期/, argument)
  }
  for (const argument of ['2026-02-31', '2026-02-29', '2026-13-01']) {
    assert.throws(() => nextVersion({ current: '26.904.1', argument }), /无法识别的日期/, argument)
  }
  for (const build of ['0', '-1', '1.5', 'seven', '65536']) {
    assert.throws(() => nextVersion({ current: '26.904.1', argument: '2026-09-04', build }), /构建序号不合法/, build)
  }
  assert.throws(() => nextVersion({ current: '26.904.1', argument: 'v26.904.3', build: '2' }), /--build/)
  // 解析与校验的边界和 verify-release 一致
  assert.equal(parseVersion('v26.910.4').version, '26.910.4')
  assert.equal(parseVersion('26.0910.4'), null)
  assert.equal(isValidVersion(parseVersion('26.229.1')), false)
  assert.equal(isValidVersion(parseVersion('28.229.1')), true, '2028 is a leap year')
})

test('the command rewrites only the desktop package version inside the given root', t => {
  const root = mkdtempSync(join(tmpdir(), 'monkeyai-version-test-'))
  t.after(() => rmSync(root, { recursive: true, force: true }))
  mkdirSync(join(root, 'apps/desktop'), { recursive: true })
  const file = join(root, 'apps/desktop/package.json')
  writeFileSync(file, JSON.stringify({ name: '@monkeyai/desktop', version: '26.904.2', buildVersion: 'stale' }, null, 2) + '\n')
  assert.equal(runVersionCommand(['--print'], root), '26.904.2')
  assert.match(runVersionCommand(['v26.910.4'], root), /26\.904\.2 -> 26\.910\.4/)
  assert.deepEqual(JSON.parse(readFileSync(file, 'utf8')), { name: '@monkeyai/desktop', version: '26.910.4' })
  assert.match(runVersionCommand(['2026-09-10'], root), /-> 26\.910\.5/)
  assert.throws(() => runVersionCommand(['v26.231.1'], root), /版本不像日期/)
  assert.equal(JSON.parse(readFileSync(file, 'utf8')).version, '26.910.5', 'a rejected input leaves the file alone')
})

test('HarmonyOS versionCode 是 YYMMDD + 两位当天序号', () => {
  assert.equal(versionCodeOf('26.1016.7'), 26101607)
  assert.equal(versionCodeOf('26.904.1'), 26090401, 'MDD 不补零，但 MM/DD 各自要补两位')
  assert.equal(versionCodeOf('26.101.1'), 26010101)
  // 当天序号超过两位就没法映射，必须报错而不是悄悄生成重复的 versionCode
  assert.throws(() => versionCodeOf('26.1016.100'), /超过 99/)
  assert.throws(() => versionCodeOf('26.231.1'), /不是合法的/)
})

test('发版时鸿蒙的 app.json5 跟着一起改', t => {
  const root = mkdtempSync(join(tmpdir(), 'monkeyai-harmony-version-'))
  t.after(() => rmSync(root, { recursive: true, force: true }))
  mkdirSync(join(root, 'apps/desktop'), { recursive: true })
  mkdirSync(join(root, 'harmony/AppScope'), { recursive: true })
  mkdirSync(join(root, 'harmony/electron'), { recursive: true })
  writeFileSync(join(root, 'apps/desktop/package.json'), JSON.stringify({ version: '26.1019.4' }, null, 2) + '\n')
  writeFileSync(join(root, 'harmony/oh-package.json5'), '{\n  "name": "monkeyai",\n  // 版本由 scripts/version.mjs 统一写\n  "version": "1.0.0",\n}\n')
  writeFileSync(join(root, 'harmony/electron/oh-package.json5'), '{\n  "name": "electron",\n  "version": "1.0.0",\n  "dependencies": { "web_engine": "file:../web_engine" },\n}\n')
  // 带注释的 JSON5：只能按字段名替换，整体解析再写回会把注释丢掉
  writeFileSync(join(root, 'harmony/AppScope/app.json5'), [
    '{',
    '  "app": {',
    '    "bundleName": "com.chaitin.monkeyai",',
    '    // 版本由 scripts/version.mjs 统一写',
    '    "versionCode": 26101702,',
    '    "versionName": "26.1017.2",',
    '  },',
    '}',
    '',
  ].join('\n'))
  const files = writeDesktopVersions(root, '26.1019.5')
  assert.deepEqual(files, ['apps/desktop/package.json', 'harmony/AppScope/app.json5', 'harmony/oh-package.json5', 'harmony/electron/oh-package.json5'])
  const app = readFileSync(join(root, 'harmony/AppScope/app.json5'), 'utf8')
  assert.match(app, /"versionName": "26\.1019\.5"/)
  assert.match(app, /"versionCode": 26101905/)
  assert.match(app, /版本由 scripts\/version\.mjs 统一写/, '注释要保留')
  const rootManifest = readFileSync(join(root, 'harmony/oh-package.json5'), 'utf8')
  const moduleManifest = readFileSync(join(root, 'harmony/electron/oh-package.json5'), 'utf8')
  assert.match(rootManifest, /"version": "26\.1019\.5"/)
  assert.match(rootManifest, /版本由 scripts\/version\.mjs 统一写/, 'ohpm 清单的注释要保留')
  assert.match(moduleManifest, /"version": "26\.1019\.5"/)
  assert.match(moduleManifest, /"web_engine": "file:\.\.\/web_engine"/, '依赖不能被版本替换改掉')
  assert.equal(JSON.parse(readFileSync(join(root, 'apps/desktop/package.json'), 'utf8')).version, '26.1019.5')
})

test('没有鸿蒙工程时发版照常进行', t => {
  const root = mkdtempSync(join(tmpdir(), 'monkeyai-no-harmony-'))
  t.after(() => rmSync(root, { recursive: true, force: true }))
  mkdirSync(join(root, 'apps/desktop'), { recursive: true })
  writeFileSync(join(root, 'apps/desktop/package.json'), JSON.stringify({ version: '26.1019.4' }) + '\n')
  assert.deepEqual(writeDesktopVersions(root, '26.1019.5'), ['apps/desktop/package.json'])
})

function mobileVersionFixture(t) {
  const root = mkdtempSync('/tmp/opencode/mobile-version-')
  t.after(() => rmSync(root, { recursive: true, force: true }))
  const files = {
    'apps/desktop/package.json': JSON.stringify({ version: '26.1031.1' }),
    'mobile/package.json': JSON.stringify({ version: '26.1031.1' }),
    'mobile/android/app/build.gradle': '// 保留原有签名与构建配置\nandroid { defaultConfig {\n    versionCode 26103101\n    versionName "26.1031.1"\n} }\n',
    'mobile/ios/MonkeyAiChat.xcodeproj/project.pbxproj': '// Debug 和 Release 都要同步\nDebug { CURRENT_PROJECT_VERSION = 26103101; MARKETING_VERSION = 26.1031.1; }\nRelease { CURRENT_PROJECT_VERSION = 26103101; MARKETING_VERSION = 26.1031.1; }\n',
  }
  for (const [file, text] of Object.entries(files)) {
    mkdirSync(join(root, file, '..'), { recursive: true })
    writeFileSync(join(root, file), text)
  }
  return { root, files }
}

test('统一升版同时更新 Android 与 iOS 的所有配置，返回清单供发版提交', t => {
  const { root } = mobileVersionFixture(t)
  const files = writeDesktopVersions(root, '26.1102.2')
  assert.ok(files.includes('mobile/android/app/build.gradle'))
  assert.ok(files.includes('mobile/ios/MonkeyAiChat.xcodeproj/project.pbxproj'))
  const android = readFileSync(join(root, 'mobile/android/app/build.gradle'), 'utf8')
  assert.match(android, /versionCode 26110202/)
  assert.match(android, /versionName "26\.1102\.2"/)
  assert.match(android, /保留原有签名与构建配置/)
  const ios = readFileSync(join(root, 'mobile/ios/MonkeyAiChat.xcodeproj/project.pbxproj'), 'utf8')
  assert.equal(ios.match(/CURRENT_PROJECT_VERSION = 26110202;/g)?.length, 2)
  assert.equal(ios.match(/MARKETING_VERSION = 26\.1102\.2;/g)?.length, 2)
  assert.equal(JSON.parse(readFileSync(join(root, 'mobile/package.json'), 'utf8')).version, '26.1102.2')
})

test('Android/iOS 清单缺少字段时拒绝部分升版，不改包版本或其他原生清单', t => {
  const { root, files } = mobileVersionFixture(t)
  const broken = 'mobile/ios/MonkeyAiChat.xcodeproj/project.pbxproj'
  files[broken] = 'CURRENT_PROJECT_VERSION = 26103101;\n'
  writeFileSync(join(root, broken), files[broken])
  assert.throws(() => writeDesktopVersions(root, '26.1102.2'), /缺少版本字段/)
  for (const [file, text] of Object.entries(files)) assert.equal(readFileSync(join(root, file), 'utf8'), text, file)
})
