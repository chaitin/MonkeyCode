import assert from "node:assert/strict"
import { readFileSync, readdirSync } from "node:fs"
import { join } from "node:path"
import test from "node:test"
import { fileURLToPath } from "node:url"

import { createInstance } from "i18next"
import { parse } from "yaml"

import { SUPPORTED_LANGUAGES } from "../src/i18n/language.ts"
import { enUS } from "../src/i18n/locales/en-US.ts"
import { zhCN } from "../src/i18n/locales/zh-CN.ts"

const backend = fileURLToPath(new URL("../../backend/", import.meta.url))
const api = parse(readFileSync(join(backend, "api/admin.yaml"), "utf8"))
const resources = {}
for (const language of SUPPORTED_LANGUAGES) {
  const module = await import("../src/i18n/locales/" + language + ".ts")
  resources[language] = { translation: Object.values(module)[0] }
}

// 与 audit.routeEvent 的回退规则一致，覆盖未写入业务事件的请求（含失败请求）。
function routeEvent(method, path) {
  const parts = path.replace(/^\/api\/admin\/v1\//, "").split("/")
  let target = parts[0]
  if (
    [
      "models",
      "users",
      "groups",
      "rules",
      "skills",
      "experts",
      "connectors",
      "tags",
    ].includes(target)
  ) {
    target = target.slice(0, -1)
  } else if (target === "settings") {
    target = "setting"
  } else if (target === "api-keys") {
    target = "api_key"
  } else if (target === "billing") {
    target = parts[1] ?? target
  } else if (target === "connector-providers") {
    target = "provider"
  }
  let action = {
    post: "create",
    put: "update",
    patch: "update",
    delete: "delete",
  }[method]
  if (parts.length > 2 && !parts.at(-1).includes("{")) {
    action = parts.at(-1).replaceAll("-", "_")
  }
  if (method === "post" && parts.join("/") === "models/discover") {
    action = "discover"
  }
  return {
    targets:
      target === "resources"
        ? ["rule", "skill", "expert", "connector", "kb"]
        : [target],
    action,
  }
}

function assertTranslation(i18n, group, code, origin) {
  const key = "audit." + group + "." + code
  assert.ok(i18n.exists(key), origin + ": " + key)
  const value = i18n.t(key, { defaultValue: code })
  assert.equal(typeof value, "string", origin + ": " + key)
  assert.ok(value.trim(), origin + ": " + key)
  assert.notEqual(value, code, origin + ": " + key)
}

async function translator(language) {
  const i18n = createInstance()
  await i18n.init({
    resources,
    lng: language,
    fallbackLng: false,
    interpolation: { escapeValue: false },
  })
  return i18n
}

test("全部后台写接口的审计回退编码都有中英文翻译", async (t) => {
  let checked = 0
  for (const language of ["zh-CN", "en-US"]) {
    const i18n = await translator(language)
    for (const [path, methods] of Object.entries(api.paths)) {
      if (!path.startsWith("/api/admin/v1/")) continue
      for (const method of Object.keys(methods)) {
        if (!["post", "put", "patch", "delete"].includes(method)) continue
        const event = routeEvent(method, path)
        const origin = language + " " + method + " " + path
        for (const target of event.targets) {
          assertTranslation(i18n, "targets", target, origin)
        }
        assertTranslation(i18n, "actions", event.action, origin)
        checked++
      }
    }
  }
  assert.ok(checked > 0)
  t.diagnostic("已验证 " + checked / 2 + " 个后台写接口的中英文审计回退词条")
})

function goSources(directory) {
  return readdirSync(directory, { withFileTypes: true }).flatMap((entry) => {
    const path = join(directory, entry.name)
    if (entry.isDirectory()) return entry.name === "sqlc" ? [] : goSources(path)
    return entry.name.endsWith(".go") && !entry.name.endsWith("_test.go")
      ? [{ path, source: readFileSync(path, "utf8") }]
      : []
  })
}

const businessKeys = { actions: new Set(), targets: new Set() }
for (const { source } of goSources(join(backend, "internal"))) {
  for (const [, event] of source.matchAll(/\baudit\.Event\{([^}]+)\}/g)) {
    for (const [field, group] of [
      ["Action", "actions"],
      ["TargetType", "targets"],
    ]) {
      const literal = event.match(new RegExp(field + ':\\s*"([^"]+)"\\s*[,}]'))
      if (literal) businessKeys[group].add(literal[1])
    }
  }
  for (const [, action] of source.matchAll(
    /(?:\bAudit|\brecordContentChange)\([^\n]+,\s*"([^"]+)"\)/g
  )) {
    businessKeys.actions.add(action)
  }
}

// 以下动作由后端拼接生成，不能仅靠字符串字面量扫描发现。
for (const [prefix, actions] of [
  [
    "endpoint.",
    [
      "register",
      "publish",
      "bind_identity",
      "rename",
      "revoke",
      "restore",
      "execution_revoke",
    ],
  ],
  ["device.", ["approved", "denied", "cloud_approved"]],
  ["pairing.", ["approved"]],
  ["session.", ["purge"]],
  ["environment.billing.", ["update"]],
  ["import_", ["create", "update", "retire", "restore"]],
  [
    "",
    [
      "create",
      "update",
      "delete",
      "save",
      "share",
      "unshare",
      "sign_in",
      "sign_out",
    ],
  ],
]) {
  for (const action of actions) businessKeys.actions.add(prefix + action)
}
for (const target of [
  "host",
  "model",
  "user",
  "group",
  "rule",
  "skill",
  "expert",
  "connector",
  "connector_credential",
  "mcp_tool",
  "tag",
  "kb",
]) {
  businessKeys.targets.add(target)
}

test("业务审计事件及带点号动作在所有支持语言中均可解析", async () => {
  for (const language of SUPPORTED_LANGUAGES) {
    const i18n = await translator(language)
    for (const [group, keys] of Object.entries(businessKeys)) {
      for (const code of keys) assertTranslation(i18n, group, code, language)
    }
  }
})

function leafKeys(object, prefix = "") {
  return Object.entries(object)
    .flatMap(([key, value]) => {
      const path = prefix ? prefix + "." + key : key
      return typeof value === "object" ? leafKeys(value, path) : [path]
    })
    .sort()
}

test("中英文审计词条一致且未知编码仍保留原值", async () => {
  assert.deepEqual(leafKeys(zhCN.audit), leafKeys(enUS.audit))
  const i18n = await translator("zh-CN")
  for (const key of leafKeys(zhCN.audit)) {
    const label = i18n.t("audit." + key)
    assert.equal(typeof label, "string")
    assert.match(label, /\p{Script=Han}/u, key)
  }
  for (const [group, code] of [
    ["actions", "unknown.action"],
    ["targets", "unknown_target"],
  ]) {
    assert.equal(
      i18n.t("audit." + group + "." + code, { defaultValue: code }),
      code
    )
  }
})
