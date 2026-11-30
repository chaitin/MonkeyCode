/**
 * [INPUT]: 依赖真实语言入口、i18next、随包词表，以及可控的宿主偏好和资源加载替身。
 * [OUTPUT]: 验证普通构建的十语入口、各窗口语言隔离、快速切换、离线加载失败、偏好保存失败及启动回退。覆盖项目排序方向、技能导入分类名与专家导入进度的本地化。区分阿语设备向导和错误提示中的安装、更新及运行命令。
 * [POS]: 桌面语言切换的渲染进程回归。每个窗口有独立语言实例和文档根元素。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
import assert from 'node:assert/strict'
import { createRequire } from 'node:module'
import { readFileSync } from 'node:fs'
import { test } from 'node:test'
import type { DesktopLocale } from '@monkeyai/host-bridge'
import { DESKTOP_LOCALES, resolveDesktopLocale } from '@monkeyai/protocol/desktop-locale'
import { createSourceLoader } from './helpers/load-source.ts'

const require = createRequire(import.meta.url)
const ts = require('typescript') as typeof import('typescript')
const source = readFileSync(new URL('../src/shared/i18n/index.ts', import.meta.url), 'utf8')
const code = ts.transpileModule(source.replace('import.meta.env.DEV', 'false'), {
  compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022, esModuleInterop: false },
}).outputText
const resource = (module: string) => require('../src/shared/i18n/' + module + '.ts')

function strings(tree: Record<string, unknown>, prefix = ''): Record<string, string> {
  const values: Record<string, string> = {}
  for (const [key, value] of Object.entries(tree)) {
    const path = prefix + key
    if (typeof value === 'string') values[path] = value
    else {
      assert.ok(value && typeof value === 'object' && !Array.isArray(value), path)
      Object.assign(values, strings(value as Record<string, unknown>, path + '.'))
    }
  }
  return values
}

function catalog(locale: DesktopLocale) {
  const pack = resource('./locales/' + locale).default
  if (locale !== 'zh-CN' && locale !== 'en-US') return strings(pack)
  const suffix = locale === 'zh-CN' ? 'Zh' : 'En'
  return strings({ ...pack, branding: resource('./locales/branding')['branding' + suffix], schedule: resource('./locales/schedules')['schedule' + suffix] })
}

test('逐项检查十种随包语言的文案、具名插值和当地复数类别', () => {
  const english = catalog('en-US')
  const plurals = Object.keys(english).filter(key => key.endsWith('_one')).map(key => key.slice(0, -4))
  const parameters = (text: string) => [...new Set(text.match(/\{\{[^{}]+\}\}/g) ?? [])].sort()
  for (const { value: locale } of DESKTOP_LOCALES) {
    const actual = catalog(locale), expected = { ...english }
    for (const base of plurals) {
      delete expected[base + '_one']
      delete expected[base + '_other']
      // 简中历史词表使用不带后缀的数量文案，i18next 可直接按基础键取值。
      if (locale === 'zh-CN') expected[base] = english[base + '_other']!
      else for (const suffix of new Intl.PluralRules(locale).resolvedOptions().pluralCategories) {
        expected[base + '_' + suffix] = english[base + '_' + suffix] ?? english[base + '_other']!
      }
    }
    assert.deepEqual(Object.keys(actual).sort(), Object.keys(expected).sort(), locale)
    for (const [key, source] of Object.entries(expected)) {
      assert.ok(actual[key]!.trim(), locale + ' ' + key)
      const used = parameters(actual[key]!)
      // 阿语的零、单数和双数已经准确给出数量，可以省略额外的数字。
      const impliedCount = locale === 'ar' && /_(zero|one|two)$/.test(key)
      const required = parameters(source).filter(param =>
        !(impliedCount && param === '{{count, number}}' && !used.includes(param)))
      assert.deepEqual(used, required, locale + ' ' + key)
    }
  }
})

test('项目排序说明标明字段与方向，阿语移除确认隔离项目原名', () => {
  const japanese = catalog('ja-JP')
  for (const [field, label] of [['created', '作成'], ['updated', '更新']] as const) {
    for (const [direction, order] of [['asc', '古い順'], ['desc', '新しい順']] as const) {
      const caption = japanese[`projects.sort.${field}-${direction}`]!
      assert.ok(caption.includes(label) && caption.includes(order), caption)
    }
  }
  const arabic = catalog('ar')
  assert.ok(arabic['projects.removeTitle']!.includes('\u2068{{name}}\u2069'))
  assert.ok(arabic['projects.remove']!.includes('الشريط الجانبي'))
})

test('桌面配对、凭据、反馈和云电脑操作使用所选语言', async () => {
  // 仅检查曾串入其他语言的界面流程；品牌名、用户文件名和代码示例可合法混排。
  const affected = {
    'ko-KR': /^(settings\.(pairing|skills)\.|settings\.models\.keyMissingHint$|errors\.codes\.credentials_|session\.contextAlmostFull$)/,
    'ru-RU': /^(feedback\.|session\.creationFailedHint$|capabilities\.issues\.credentialRequired$|settings\.(experts\.detailIssues|tools)\.)/,
    'es-419': /^settings\.account\.hideIdentityHint$/,
    'fr-FR': /^settings\.remoteAccess\.reasons\.device_revoked$/,
    'de-DE': /^session\.duration\.label$/,
    ar: /^(workspace\.browser\.capture|session\.thought(Collapse|Expand))$/,
  }
  for (const [locale, keys] of Object.entries(affected)) {
    const terms = Object.entries(catalog(locale as DesktopLocale)).filter(([key]) => keys.test(key))
    assert.ok(terms.length, locale)
    for (const [key, value] of terms) {
      assert.doesNotMatch(value, /[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}]/u, locale + ' ' + key)
      if (locale !== 'ru-RU') assert.doesNotMatch(value, /\p{Script=Cyrillic}/u, locale + ' ' + key)
    }
  }
  const window = windowFixture({ save: async () => {} })
  await window.initI18n('es-419')
  assert.equal(window.i18n.t('settings.cloudComputers.page', { page: 2 }), 'Página 2')
  assert.equal(window.i18n.t('settings.cloudComputers.page', { page: 12345 }), 'Página 12,345')
  assert.equal(window.i18n.t('settings.cloudComputers.previous'), 'Anterior')
  assert.equal(window.i18n.t('settings.cloudComputers.next'), 'Siguiente')
  const russian = catalog('ru-RU')
  const menu = '«' + russian['settings.credentials.manage'] + '»'
  assert.ok(russian['settings.tools.inlineCredentialHint']!.includes(menu))
  assert.ok(russian['settings.tools.credentialsManagedHint']!.includes(menu))
})

function windowFixture(options: {
  save: (locale: DesktopLocale) => Promise<void>
  load?: (module: string) => unknown
}) {
  const i18n: typeof import('i18next').default = require('i18next').createInstance()
  const doc = { documentElement: { lang: '', dir: '' } }
  const notices: string[] = [], markdown: string[] = []
  const deps: Record<string, unknown> = {
    i18next: { default: i18n },
    '@/shared/prefs/store': { usePrefs: { getState: () => ({ saveLocale: options.save }) } },
    '@/shared/markdown/i18n': { applyMarkdownLocale: (value: string) => markdown.push(value) },
    sonner: { toast: { error: (value: string) => notices.push(value) } },
  }
  const exports = {} as typeof import('../src/shared/i18n/index.ts')
  new Function('require', 'exports', 'document', code)((id: string) => {
    if (id.startsWith('./locales/')) return options.load ? options.load(id) : resource(id)
    return deps[id] ?? require(id)
  }, exports, doc)
  return { ...exports, i18n, root: doc.documentElement, notices, markdown }
}

test('知识库目录条目数随当前语言匹配单数、双数与复数', async () => {
  const win = windowFixture({ save: async () => {} })
  await win.initI18n('ar')
  const countText = (count: number) => win.i18n.t('settings.knowledgeBases.entryCount', { count })
  const arabicNumber = new Intl.NumberFormat('ar')
  assert.equal(countText(0), 'لا توجد عناصر')
  assert.equal(countText(1), 'عنصر واحد')
  assert.equal(countText(2), 'عنصران')
  assert.equal(countText(3), arabicNumber.format(3) + ' عناصر')
  assert.equal(countText(11), arabicNumber.format(11) + ' عنصرًا')
  await win.setLocale('ru-RU')
  assert.deepEqual([1, 2, 11, 21].map(countText), ['1 элемент', '2 элемента', '11 элементов', '21 элемент'])
  await win.setLocale('en-US')
  assert.deepEqual([0, 1, 2].map(countText), ['0 items', '1 item', '2 items'])
})

test('技能导入提示引用实际分类，资源错误说明升级服务器与重新打包', async () => {
  const win = windowFixture({ save: async () => {} })
  await win.initI18n('en-US')
  const t = win.i18n.t.bind(win.i18n)
  for (const { value } of DESKTOP_LOCALES) {
    await win.setLocale(value)
    for (const key of ['invalidImportName', 'nameHint']) {
      const hint = t('settings.skills.' + key)
      for (const allowed of ['A–Z', 'a–z', '0–9', '-', '_']) assert.ok(hint.includes(allowed), value + ' ' + key)
    }
    const progress = t('settings.skills.importProgress', { current: 'demo_skill', completed: 1024, total: 2048 })
    const numbers = new Intl.NumberFormat(value)
    for (const expected of ['demo_skill', numbers.format(1024), numbers.format(2048)]) assert.ok(progress.includes(expected), value)
    const category = t('settings.skills.categories.mine')
    for (const key of ['confirmImportHint', 'importExistsHint']) assert.ok(t('settings.skills.' + key, { category }).includes(category), value + ' ' + key)
  }
  await win.setLocale('ja-JP')
  assert.equal(t('settings.experts.importCount', { done: 2, total: 5 }), '全 5 ステップ中 2 ステップ完了')
  await win.setLocale('ko-KR')
  assert.equal(t('settings.experts.importCount', { done: 2, total: 5 }), '전체 5단계 중 2단계 완료')
  await win.setLocale('ar')
  assert.match(t('settings.experts.knowledgeUnavailable'), /حدّث الخادم/)
  assert.match(t('settings.skills.outsidePackageRoot', { path: 'extra.txt' }), /extra[.]txt.*أنشئ ملف ZIP جديدًا/)
})

test('阿语区分首次安装、更新执行设备、运行安装命令和找回项目目录', async () => {
  const window = windowFixture({ save: async () => {} })
  await window.initI18n('ar')
  const t = window.i18n.t.bind(window.i18n)
  assert.match(t('settings.devices.install.desktopSteps'), /ثبّت تطبيق سطح المكتب على الجهاز الآخر/)
  assert.match(t('settings.devices.hints.desktop.incompatible'), /حدّث تطبيق سطح المكتب على كلا الجهازين/)
  assert.match(t('settings.devices.hints.standalone.incompatible'), /على هذا الكمبيوتر وبيئة التشغيل على الجهاز الآخر/)
  assert.match(t('settings.devices.install.transfer', { arch: 'arm64' }), /arm64.*احتفظ باسم الملف.*نفّذ أمر التثبيت/)
  for (const key of ['schedule.attachmentUnsupported', 'schedule.copyUnsupported', 'schedule.mediaUnsupported']) {
    assert.match(t(key), /حدّث.*بيئة التشغيل على الجهاز/, key)
  }
  assert.match(t('errors.codes.project_folder_missing'), /أعِد المجلد إلى موقعه الأصلي/)
  assert.match(t('browserControl.setupHint'), /^ثبّت إضافة/)
  assert.match(t('browserControl.errors.browser_extension_missing'), /حدّث MonkeyAI أو أعِد تثبيته/)
})

test('普通构建的设置与主进程均可选择并恢复管理端的十种语言', () => {
  const expected = ['zh-CN', 'en-US', 'zh-TW', 'ja-JP', 'ko-KR', 'es-419', 'fr-FR', 'de-DE', 'ru-RU', 'ar']
  const window = windowFixture({ save: async () => {} })
  assert.deepEqual(window.LOCALES.map(option => option.value), expected)
  for (const locale of expected) assert.equal(resolveDesktopLocale(locale, ['en-US'], false), locale)
  for (const [system, matched] of [['zh-Hant-HK', 'zh-TW'], ['zh-Hans-HK', 'zh-CN'], ['zh-CN-u-tz-hk', 'zh-CN'], ['zh-TW-x-hans', 'zh-TW'], ['es-MX', 'es-419'], ['ar-EG', 'ar']] as const) {
    assert.equal(resolveDesktopLocale(undefined, [system], false), matched)
  }
})

test('三个窗口跟随同一语言偏好，各自加载随包词表，广播不会触发其他窗口写回', async () => {
  const saves: string[] = []
  const save = async (locale: DesktopLocale) => {
    saves.push(locale)
    await Promise.all(windows.map(win => win.setLocale(locale)))
  }
  const windows = [windowFixture({ save }), windowFixture({ save }), windowFixture({ save })]
  await Promise.all(windows.map(win => win.initI18n('en-US')))
  for (const locale of ['ja-JP', 'ar', 'zh-CN'] as const) {
    await windows[0]!.selectLocale(locale)
    for (const win of windows) {
      assert.equal(win.root.lang, locale)
      assert.equal(win.root.dir, locale === 'ar' ? 'rtl' : 'ltr')
      assert.equal(win.markdown.at(-1), locale)
      assert.equal(win.i18n.t('canvasView.minimap'), resource('./locales/' + locale).default.canvasView.minimap)
    }
  }
  assert.deepEqual(saves, ['ja-JP', 'ar', 'zh-CN'])
})

test('慢资源晚于后一次选择返回时，不改变界面或设备偏好', async () => {
  let release!: (module: unknown) => void
  const slow = new Promise(resolve => { release = resolve })
  const saves: string[] = []
  const win = windowFixture({
    save: async locale => { saves.push(locale) },
    load: id => id.endsWith('/ja-JP') ? slow : resource(id),
  })
  await win.initI18n('en-US')
  const first = win.selectLocale('ja-JP')
  await win.selectLocale('ar')
  release(resource('./locales/ja-JP'))
  await first
  assert.deepEqual(saves, ['ar'])
  assert.deepEqual(win.root, { lang: 'ar', dir: 'rtl' })
})

test('资源缺失保留可用界面和设备选择，保存失败只恢复发起窗口', async () => {
  let writes = 0
  const win = windowFixture({
    save: async () => { writes++; throw Error('disk_full') },
    load: id => { if (id.endsWith('/ja-JP')) throw Error('missing_chunk'); return resource(id) },
  })
  assert.equal(await win.initI18n('ja-JP'), 'zh-CN')
  await win.selectLocale('ja-JP')
  assert.equal(writes, 0)
  assert.equal(win.notices.at(-1), resource('./locales/zh-CN').default.common.languageLoadFailed)
  await win.selectLocale('ar')
  assert.equal(writes, 1)
  assert.deepEqual(win.root, { lang: 'zh-CN', dir: 'ltr' })
  assert.equal(win.notices.at(-1), resource('./locales/zh-CN').default.common.languageSaveFailed)
})

test('模板显示执行设备公布的真实文件名，旧设备仅使用已有的中英文样例', () => {
  const loader = createSourceLoader({})
  const { onboardingAttachments } = loader.load(loader.source('features/schedules/onboarding.ts')) as typeof import('../src/features/schedules/onboarding.ts')
  const files = {
    'fr-FR/checklist': 'Liste de vérification du premier jour.md',
    'fr-FR/accounts': 'Guide de configuration des comptes.md',
    'fr-FR/training': 'Programme de formation de la première semaine.csv',
  }
  for (const ref of onboardingAttachments('fr-FR', files)) {
    const key = ref.uri.slice('schedule-sample:'.length) as keyof typeof files
    assert.equal(ref.name, files[key])
    assert.ok(readFileSync(new URL('../../runtime/internal/schedule/onboarding/fr-FR/' + ref.name, import.meta.url), 'utf8').length > 0)
  }
  assert.equal(onboardingAttachments('fr-FR')[0]!.name, 'First-day checklist.md')
  assert.equal(onboardingAttachments('zh-TW')[0]!.uri, 'schedule-sample:zh/checklist')
  assert.equal(onboardingAttachments('ja-JP', { 'ja-JP/checklist': 'missing.md' })[0]!.uri, 'schedule-sample:en/checklist')
})
