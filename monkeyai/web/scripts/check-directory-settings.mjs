import assert from "node:assert/strict"
import { stat } from "node:fs/promises"
import path from "node:path"
import { fileURLToPath } from "node:url"
import { chromium } from "playwright-core"

const dist = fileURLToPath(new URL("../dist/", import.meta.url))
const browser = await chromium.launch({
  executablePath: process.env.CHROME_BIN,
})
try {
  for (const width of [390, 1280]) {
    const page = await browser.newPage({
      viewport: { width, height: 844 },
      locale: "zh-CN",
      colorScheme: width === 390 ? "dark" : "light",
    })
    page.setDefaultTimeout(6000)
    const calls = []
    const errors = []
    page.on("pageerror", (e) => errors.push(e.message))
    const entry = {
      name: "Alice",
      email: "alice@example.test",
      subject: "test-subject",
    }
    const state = { enabled: false, revision: 0, config: {} }
    await page.route("**/*", async (route) => {
      const req = route.request(),
        p = new URL(req.url()).pathname
      if (p.startsWith("/api/")) {
        const json = (body) => route.fulfill({ json: body })
        if (p === "/api/auth/v1/session")
          return json({
            authenticated: true,
            user: {
              id: "admin",
              email: "admin@example.test",
              role: "admin",
              name: "管理员",
            },
          })
        if (p === "/api/admin/v1/ldap") return json(state)
        if (p.startsWith("/api/admin/v1/ldap/")) {
          const action = p.split("/").pop(),
            body = req.postDataJSON()
          calls.push(action)
          assert.equal(body.revision, state.revision)
          if (action === "test") return json(entry)
          if (action === "save") {
            assert.equal(body.config.id_attribute, "objectGUID")
            assert.equal(body.config.auto_register, true)
            Object.assign(state, {
              revision: 1,
              enabled: true,
              config: body.config,
            })
            return json({ saved: true })
          }
          if (action === "lookup")
            return json({
              entry,
              member_id: "local-member",
              member_email: entry.email,
              member_name: "Alice",
              member_role: "user",
            })
          if (action === "bind") {
            assert.equal(body.memberID, "local-member")
            assert.equal(body.subject, entry.subject)
            return json({ bound: true })
          }
          if (action === "disable") {
            state.enabled = false
            return json({ saved: true })
          }
          throw Error(action)
        }
        return json({
          settings: [],
          items: [],
          tags: [],
          groups: [],
          users: [],
        })
      }
      const candidate = path.resolve(dist, "." + p)
      const file =
        candidate.startsWith(dist) &&
        (await stat(candidate)
          .then((s) => s.isFile())
          .catch(() => false))
          ? candidate
          : path.join(dist, "index.html")
      return route.fulfill({ path: file })
    })
    await page.goto("http://ldap.test/admin/settings/other")
    const card = page
      .locator('[data-slot="card"]')
      .filter({ has: page.getByText("企业目录认证（LDAP）", { exact: true }) })
      .first()
    await card.getByRole("button", { name: "配置", exact: true }).click()
    const dlg = page.getByRole("dialog")
    await dlg.getByRole("combobox").click()
    await page.getByRole("option", { name: "Active Directory" }).click()
    await dlg.getByLabel("目录地址").fill("ldaps://ldap.example.test:636")
    await dlg.getByLabel("Base DN").fill("dc=example,dc=test")
    await dlg.getByLabel("Bind DN").fill("cn=reader,dc=example,dc=test")
    await dlg.getByLabel("服务账号密码").fill("test-fixture")
    await dlg.getByLabel("样例目录登录名").fill("alice")
    await dlg.getByRole("switch").focus()
    await page.keyboard.press("Space")
    await dlg.getByRole("button", { name: "仅测试" }).click()
    await dlg.getByText("已找到样例用户").waitFor()
    assert.deepEqual(calls, ["test"])
    assert.ok(await dlg.evaluate((el) => el.scrollWidth <= el.clientWidth + 1))
    await dlg.getByRole("button", { name: "验证并启用" }).click()
    await card.getByRole("button", { name: "绑定已有成员" }).click()
    await dlg.getByLabel("本地成员邮箱").fill(entry.email)
    await dlg.getByLabel("目录登录名").fill("alice")
    await dlg.getByRole("button", { name: "核对双方身份" }).click()
    await dlg.getByRole("button", { name: "已核实，确认绑定" }).waitFor()
    await dlg.getByLabel("目录登录名").fill("alice2")
    assert.equal(
      await dlg.getByRole("button", { name: "已核实，确认绑定" }).count(),
      0
    )
    await dlg.getByRole("button", { name: "核对双方身份" }).click()
    await dlg.getByRole("button", { name: "已核实，确认绑定" }).click()
    await card.getByRole("button", { name: "禁用", exact: true }).click()
    const alert = page.getByRole("alertdialog")
    await alert.getByRole("button", { name: "取消" }).click()
    assert.ok(!calls.includes("disable"))
    await card.getByRole("button", { name: "禁用", exact: true }).click()
    await alert.getByRole("button", { name: "禁用", exact: true }).click()
    await card.getByText("已禁用", { exact: true }).waitFor()
    assert.deepEqual(calls, [
      "test",
      "save",
      "lookup",
      "lookup",
      "bind",
      "disable",
    ])
    assert.deepEqual(errors, [])
    await page.close()
    console.log(width + "px：LDAP 配置、试连、绑定和停用确认通过")
  }
} finally {
  await browser.close()
}
