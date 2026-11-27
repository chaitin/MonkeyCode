import assert from "node:assert/strict"
import test from "node:test"
import { createInstance } from "i18next"
import { ar } from "../src/i18n/locales/ar.ts"
import { deDE } from "../src/i18n/locales/de-DE.ts"
import { enUS } from "../src/i18n/locales/en-US.ts"
import { es419 } from "../src/i18n/locales/es-419.ts"
import { frFR } from "../src/i18n/locales/fr-FR.ts"
import { jaJP } from "../src/i18n/locales/ja-JP.ts"
import { koKR } from "../src/i18n/locales/ko-KR.ts"
import { ruRU } from "../src/i18n/locales/ru-RU.ts"
import { zhCN } from "../src/i18n/locales/zh-CN.ts"
import { zhTW } from "../src/i18n/locales/zh-TW.ts"
import { LocalizedError, uiError, translateMessage } from "../src/lib/ui-message.ts"
import { ApiError } from "../src/lib/api.ts"
import { dateTime, cycleNames, stateNames, entryNames } from "../src/lib/billing.ts"

const locales = {
  "zh-CN": zhCN, "en-US": enUS, "zh-TW": zhTW, "ja-JP": jaJP, "ko-KR": koKR,
  "de-DE": deDE, "fr-FR": frFR, "es-419": es419, "ru-RU": ruRU, ar,
}
const namespaces = Object.keys(enUS)
const section = (locale, path) => path.split(".").reduce((value, key) => value?.[key], locale)

function leaves(value, prefix = "") {
  return Object.fromEntries(Object.entries(value).flatMap(([key, child]) => {
    const path = prefix ? prefix + "." + key : key
    return typeof child === "object" && child !== null
      ? Object.entries(leaves(child, path))
      : [[path, child]]
  }))
}
function placeholders(value) {
  return [...new Set([...value.matchAll(/\{\{\s*-?\s*([^},\s]+)[^}]*\}\}/g)].map(match => match[1]))].sort()
}
function tags(value) {
  return [...value.matchAll(/<\/?([A-Za-z][\w-]*)\s*\/?\s*>/g)].map(match => match[0]).sort()
}
async function translator(lng = "zh-CN") {
  const instance = createInstance()
  await instance.init({
    lng,
    fallbackLng: false,
    resources: Object.fromEntries(Object.entries(locales).map(([language, translation]) => [language, { translation }])),
    interpolation: { escapeValue: false },
  })
  return instance
}

const pluralKey = "engineHosts.expiresInMinutes"
const normalizeKey = key => key.replace(/^(engineHosts\.expiresInMinutes)_(zero|one|two|few|many|other)$/, "$1")

test("全站词条在十语言中键、插值和富文本标记一致", async () => {
  const instance = await translator()
  for (const [language, locale] of Object.entries(locales)) {
    await instance.changeLanguage(language)
    for (const namespace of namespaces) {
      assert.ok(section(locale, namespace), language + ":" + namespace)
      const expected = leaves(section(enUS, namespace))
      const actual = leaves(section(locale, namespace))
      const normalized = entries => [...new Set(Object.keys(entries).map(normalizeKey))].sort()
      assert.deepEqual(normalized(actual), normalized(expected), language + ":" + namespace)
      if (language !== "en-US") assert.notEqual(section(locale, namespace), section(enUS, namespace), language + ":" + namespace + " 不可直接继承英文对象")
      for (const [key, value] of Object.entries(actual)) {
        const path = namespace + "." + key
        assert.equal(typeof value, "string", language + ":" + path)
        if (path !== "pages.overview.description") assert.ok(value.trim(), language + ":" + path)
        const baseline = normalizeKey(key) === pluralKey ? expected[pluralKey + "_other"] : expected[key]
        const expectedPlaceholders = path === "pages.membersAndGroups.joinedAt" && ["zh-CN", "zh-TW"].includes(language)
          ? ["day", "month", "year"]
          : placeholders(baseline)
        assert.deepEqual(placeholders(value), expectedPlaceholders, language + ":" + path)
        assert.deepEqual(tags(value), tags(baseline), language + ":" + path)
        assert.ok(instance.exists(path), language + ":" + path)
      }
    }
  }
})

test("授权有效期按各语言复数规则完整解析", async () => {
  const instance = await translator()
  for (const [language, locale] of Object.entries(locales)) {
    await instance.changeLanguage(language)
    const hosts = locale.pages.engineHosts
    const rules = new Intl.PluralRules(language)
    for (const category of rules.resolvedOptions().pluralCategories) {
      assert.ok(hosts["expiresInMinutes_" + category] || hosts.expiresInMinutes, language + ":" + category)
    }
    for (const count of [0, 1, 2, 3, 5, 11, 21, 100, 1000000]) {
      const expected = hosts["expiresInMinutes_" + rules.select(count)] || hosts.expiresInMinutes
      assert.equal(instance.t("pages.engineHosts.expiresInMinutes", { count }), expected.replace(/\{\{\s*count\s*\}\}/g, String(count)), language + ":" + count)
    }
  }
})

test("已保存的错误元数据随语言切换重新翻译", async () => {
  const instance = await translator()
  const stored = uiError(new LocalizedError("webUi.requestFailed", "请求失败"), "webUi.requestFailed")
  const outputs = new Set()
  for (const language of ["zh-CN", "en-US", "de-DE", "ar"]) {
    await instance.changeLanguage(language)
    const translated = translateMessage(instance.t.bind(instance), stored)
    assert.equal(translated, locales[language].webUi.requestFailed)
    outputs.add(translated)
  }
  assert.equal(outputs.size, 4)
  assert.equal(translateMessage(instance.t.bind(instance), "服务端原始错误"), "服务端原始错误")
})

test("默认 API 错误携带翻译元数据且保留服务端错误及状态", () => {
  const fallback = new ApiError(500)
  assert.equal(fallback.message, "请求失败")
  assert.deepEqual(uiError(fallback, "webUi.requestFailed"), { key: "webUi.requestFailed", values: undefined })
  const details = { reason: "authorization_denied" }
  const denied = new ApiError(403, "服务端拒绝访问", details)
  assert.equal(denied.status, 403)
  assert.equal(denied.details, details)
  assert.equal(uiError(denied, "webUi.requestFailed"), "服务端拒绝访问")
  assert.deepEqual(uiError(null, "webUi.requestFailed"), { key: "webUi.requestFailed" })
})

test("日期按所选语言展示且保持上海业务时区", () => {
  const value = "2026-11-25T20:05:06Z"
  const options = { year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit", second: "2-digit" }
  for (const language of Object.keys(locales)) {
    assert.equal(dateTime(value, options, language), new Date(value).toLocaleString(language, { ...options, timeZone: "Asia/Shanghai", hour12: false }))
  }
})

test("计费枚举显示键在十语言中均可解析", async () => {
  const instance = await translator()
  for (const language of Object.keys(locales)) {
    await instance.changeLanguage(language)
    for (const mapping of [cycleNames, stateNames, entryNames]) {
      for (const key of Object.values(mapping)) assert.ok(instance.exists(key), language + ":" + key)
    }
  }
})

test("导入警告保留容量、保留期、引用保护及旧授权恢复风险", () => {
  const concepts = {
    "zh-CN": [/停用/, /引用.*保留/, /新建.*独立/, /不覆盖/, /旧授权或凭证.*重新生效/],
    "en-US": [/disabled/, /referenced.*kept/, /creates a separate/, /without overwriting/, /reactivate old authorizations or credentials/],
    "zh-TW": [/停用/, /引用.*保留/, /建立.*獨立/, /不覆寫/, /舊授權或憑證.*重新生效/],
    "ja-JP": [/無効化/, /参照.*保持/, /独立.*作成/, /上書きせず/, /以前の認可や認証情報.*再び機能/],
    "ko-KR": [/비활성화/, /참조.*유지/, /별도.*만들/, /덮어쓰지 않고/, /이전 권한이나 인증 정보.*다시 활성화/],
    "de-DE": [/deaktiviert/, /referenzierte Ressourcen bleiben erhalten/, /erstellt eine eigene/, /ohne Überschreiben/, /alte Autorisierungen oder Zugangsdaten reaktivieren/],
    "fr-FR": [/désactivés/, /référencées.*conservées/, /crée.*distincte/, /sans écraser/, /réactiver d’anciennes autorisations ou identifiants/],
    "es-419": [/desactivan/, /conservan recursos usados/, /crea.*independiente/, /sin sobrescribir/, /reactivar autorizaciones o credenciales antiguas/],
    "ru-RU": [/отключаются/, /ресурсы.*сохраняются/, /создаёт отдельную/, /без перезаписи/, /активировать старые разрешения или учётные данные/],
    ar: [/تُعطّل/, /تُحفظ الموارد/, /ينشئ.*مستقلة/, /دون استبدال/, /تفعيل تفويضات أو بيانات اعتماد قديمة/],
  }
  for (const [language, dictionary] of Object.entries(locales)) {
    const messages = dictionary.importUi
    assert.match(messages.supportedFiles, /2 GiB/, language)
    assert.match(messages.retention, /24/, language)
    const keys = ["agentWarning", "agentWarning", "knowledgeWarning", "confirmKnowledge", "retireWarning"]
    keys.forEach((key, index) => assert.match(messages[key], concepts[language][index], language + ":" + key))
  }
})
