import assert from "node:assert/strict"
import { spawnSync } from "node:child_process"
import { fileURLToPath } from "node:url"
import test from "node:test"
import { estimateWidth } from "../scripts/check-translation-width.mjs"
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

test("宽度估算区分中日韩全角文字和拉丁半角文字", () => {
  assert.equal(estimateWidth("资源管理"), 4)
  assert.equal(estimateWidth("Resources"), 4.5)
  assert.equal(estimateWidth("リソース"), 4)
  assert.equal(estimateWidth("ｶﾀｶﾅ"), 2)
  assert.equal(estimateWidth("（管理）"), 4)
  assert.equal(estimateWidth("리소스 관리"), 5.5)
  assert.equal(estimateWidth("리소스 관리".normalize("NFD")), 5.5)
})

test("宽度估算忽略富文本标签、组合重音和方向控制符", () => {
  assert.equal(estimateWidth("<0>资源</0><strong>管理</strong>"), 4)
  assert.equal(estimateWidth("e\u0301"), estimateWidth("é"))
  assert.equal(estimateWidth("\u2067الموارد\u2069"), estimateWidth("الموارد"))
  assert.equal(estimateWidth("管理<br/>资源"), 4)
})

test("调整半角宽度不改变日文长音符的全角宽度", () => {
  assert.equal(estimateWidth("リソース", 0.6), 4)
  assert.ok(Math.abs(estimateWidth("Resources", 0.6) - 5.4) < 1e-9)
  for (const invalid of [0, -1, Number.NaN, Number.POSITIVE_INFINITY]) {
    assert.throws(() => estimateWidth("Resources", invalid), /必须为正数/)
  }
})

test("十语言已精简的入口及字段符合中文宽度60%至140%的约定估算", () => {
  const locales = { zhCN, zhTW, enUS, jaJP, koKR, deDE, frFR, es419, ruRU, ar }
  const keys = [
    "sections.aiResources",
    "pages.clientDevices.selectColumns",
    "pages.sessionReporting.clients.selectColumns",
    "pages.models.embeddingDimension",
    "landing.modesLabel",
    "pages.membersAndGroups.bulk.addOne",
    "pages.membersAndGroups.bulk.addMany",
    "pages.knowledgeBases.add",
  ]
  const lookup = (dictionary, key) => key.split(".").reduce((value, part) => value[part], dictionary)
  for (const key of keys) {
    const sourceWidth = estimateWidth(lookup(zhCN, key))
    for (const [locale, dictionary] of Object.entries(locales)) {
      const label = lookup(dictionary, key)
      const ratio = estimateWidth(label) / sourceWidth
      assert.ok(ratio >= 0.6 - 1e-9 && ratio <= 1.4 + 1e-9, locale + ": " + key + " = " + label + " (" + ratio + ")")
    }
  }
})

const scriptPath = fileURLToPath(new URL("../scripts/check-translation-width.mjs", import.meta.url))
function run(...args) {
  return spawnSync(process.execPath, [scriptPath, ...args], { encoding: "utf8" })
}

test("宽度检查列出超标候选而不把估算宣称为界面验收", () => {
  const result = run("--json")
  assert.equal(result.status, 0, result.stderr)
  const { summary, rows } = JSON.parse(result.stdout)
  assert.equal(summary.latinWidth, 0.5)
  assert.deepEqual(summary.allowedRatio, [0.6, 1.4])
  assert.deepEqual(summary.missing, [])
  assert.ok(summary.keys > 0)
  assert.ok(rows.length > 0)
  assert.equal(summary.flaggedTranslations, rows.length)
  assert.match(summary.note, /不等于浏览器排版验收/)
  assert.ok(rows.every((row) => row.ratio < 0.6 || row.ratio > 1.4))
  assert.ok(rows.every((row) => row.key !== "sections.aiResources"))
})

test("宽度检查拒绝未知或不合法参数", () => {
  for (const option of ["--unknown", "--latin-width=0", "--latin-width=NaN", "--latin-width=0.5=1", "--limit=-1", "--limit=1.5", "--limit="]) {
    const result = run(option)
    assert.notEqual(result.status, 0, option)
    assert.match(result.stderr, /必须|支持参数/)
  }
})
