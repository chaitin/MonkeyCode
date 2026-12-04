import assert from "node:assert/strict"
import { readFile, stat } from "node:fs/promises"
import path from "node:path"
import { fileURLToPath } from "node:url"
import { chromium } from "playwright-core"
const dist = fileURLToPath(new URL("../dist/", import.meta.url))
const browser = await chromium.launch({
  executablePath: process.env.CHROME_BIN,
})
try {
  const page = await browser.newPage({ locale: "zh-CN" })
  const errors = []
  page.on("pageerror", (e) => errors.push(e.message))
  await page.addInitScript(() =>
    localStorage.setItem("monkeyai-admin-language", "zh-CN")
  )
  await page.route("**/*", async (route) => {
    const u = new URL(route.request().url())
    if (u.pathname.endsWith("/resources/panel")) {
      const skill = u.searchParams.get("kind") === "skill"
      return route.fulfill({
        json: {
          enabled: true,
          summary: { resources: 1, users: 1, tasks: 9, uses: 12 },
          items: skill
            ? [
                {
                  key: "id",
                  name: "验收技能",
                  source: "builtin",
                  users: 1,
                  tasks: 9,
                  uses: 12,
                  failed: 1,
                  known: 12,
                  available: 20,
                  adopted: 8,
                },
              ]
            : [],
          coverage_from: "2026-11-01",
          usage_from: null,
          trend: [{ day: "2026-11-01", tasks: 9, users: 1, uses: 12 }],
          tools: [],
        },
      })
    }
    if (u.pathname.startsWith("/api/"))
      return route.fulfill({
        json: u.pathname.endsWith("/session")
          ? {
              authenticated: true,
              user: {
                id: "admin",
                name: "管理员",
                role: "admin",
                status: "active",
              },
            }
          : u.pathname.endsWith("/license/status")
            ? { state: "valid" }
            : {},
      })
    const p = path.resolve(dist, "." + u.pathname)
    const f =
      p.startsWith(dist) && (await stat(p).catch(() => null))?.isFile()
        ? p
        : path.join(dist, "index.html")
    return route.fulfill({
      body: await readFile(f),
      contentType:
        {
          ".js": "text/javascript",
          ".html": "text/html",
          ".css": "text/css",
          ".svg": "image/svg+xml",
          ".woff2": "font/woff2",
        }[path.extname(f)] || "application/octet-stream",
    })
  })
  await page.goto("http://task-preview.test/admin/statistics/ai-behavior")
  await page
    .getByRole("heading", { name: "资源", exact: true, level: 1 })
    .waitFor()
  const ranking = page.getByRole("list", { name: "技能 TOP 10" })
  await ranking.getByRole("button", { name: /验收技能/ }).click()
  await page.getByRole("heading", { name: "每日使用趋势 · 验收技能" }).waitFor()
  assert.equal(
    await page
      .getByRole("columnheader", { name: /^(可用任务|已采用|采用率)$/ })
      .count(),
    0
  )
  await page
    .getByRole("row")
    .filter({ hasText: "验收技能" })
    .getByRole("button")
    .click()
  await page.getByRole("heading", { name: "每日使用趋势 · 验收技能" }).waitFor()
  await page.getByRole("tab", { name: "连接器", exact: true }).click()
  await page.getByRole("heading", { name: "连接器 TOP 10" }).waitFor()
  assert.equal(
    await page.getByRole("heading", { name: "可用与已采用任务" }).count(),
    0
  )
  for (const kind of ["专家", "知识库", "规则"]) {
    await page.getByRole("tab", { name: kind, exact: true }).click()
    await page.getByRole("heading", { name: kind + " TOP 10" }).waitFor()
  }
  assert.deepEqual(errors, [])
  console.log("资源明细列、趋势下钻和各类排行榜验证通过")
} finally {
  await browser.close()
}
