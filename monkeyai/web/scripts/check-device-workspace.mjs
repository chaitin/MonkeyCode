// 使用独立浏览器上下文和协议夹具，不连接真实设备或提交真实任务。
import assert from "node:assert/strict"
import { chromium } from "playwright-core"

const origin = process.env.WEB_ORIGIN || "http://localhost:5173"
const machine = "00000000-0000-4000-8000-000000000001",
  user = "workspace-test"
const connection = "00000000-0000-4000-8000-000000000002"
const browser = await chromium.launch({
  executablePath: process.env.CHROME_BIN,
})
try {
  const context = await browser.newContext(),
    page = await context.newPage()
  const pageErrors = [],
    writes = [],
    messages = new Map([
      [
        "existing",
        [
          {
            id: "old",
            role: "assistant",
            parts: [{ type: "text", text: "原有回复" }],
          },
        ],
      ],
    ])
  let wrongTarget = false,
    writable = true
  let signedIn = false
  let devices = []
  const account = {
    id: user,
    name: "测试账号",
    email: "test@example.test",
    role: "user",
  }
  const projectFor = new Map()
  page.on("pageerror", (e) => pageErrors.push(e.message))
  await page.route("**/api/**", async (route) => {
    const req = route.request(),
      path = new URL(req.url()).pathname
    let result = {}
    if (path === "/api/auth/v1/session")
      result = { authenticated: signedIn, user: signedIn ? account : null }
    else if (path === "/api/auth/v1/methods")
      result = { password_enabled: true }
    else if (path === "/api/auth/v1/providers") result = { providers: [] }
    else if (path === "/api/auth/v1/login") {
      signedIn = true
      result = account
    } else if (path === "/api/v1/me") result = account
    else if (path === "/api/v1/endpoints")
      result = { page: 1, items: devices, total: devices.length }
    else if (path === "/api/v1/environments") result = { page: 1, items: [] }
    else if (path.endsWith("/connections")) {
      const { scopes } = req.postDataJSON()
      assert.deepEqual(
        scopes,
        writable ? ["session:read", "session:control"] : ["session:read"]
      )
      result = {
        machine_id: machine,
        connection_id: connection,
        http_base: origin + "/api/v1/endpoints/" + machine + "/proxy/",
        ticket: "fixture",
        expires_in: 900,
        protocol: { acp: 1, runtime_api: 1 },
        scopes,
      }
    } else if (path.endsWith("/proxy/read/session")) {
      assert.equal(req.headers().authorization, "Bearer fixture")
      const { params } = req.postDataJSON()
      result = {
        target: {
          userId: user,
          machineId: wrongTarget ? "another-device" : machine,
        },
        result: {
          session: { id: params.sessionId, status: "idle" },
          messages: messages.get(params.sessionId) || [],
          olderCursor: null,
        },
      }
    }
    await route.fulfill({ json: result })
  })
  const requests = []
  await page.route("**/oauth/authorize?**", async (route) => {
    requests.push(new URL(route.request().url()).searchParams)
    await route.fulfill({ contentType: "text/html", body: "授权服务夹具" })
  })
  await page.route("**/oauth/token", (route) =>
    route.fulfill({
      json: {
        access_token: "fixture",
        token_type: "Bearer",
        expires_in: 600,
        scope: "device:connect session:read session:control",
      },
    })
  )
  await page.goto(origin + "/client")
  await page.waitForURL("**/login")
  await page.locator('input[type="email"]').fill(account.email)
  assert.equal(requests.length, 0)
  await page.locator('input[type="password"]').fill("fixture-password")
  await page.locator('button[type="submit"]').click()
  await page.waitForURL("**/oauth/authorize?**")
  assert.equal(requests.length, 1)
  await page.goto(origin + "/client?authorization=cancelled")
  await page.getByRole("button", { name: "重新授权" }).click()
  await page.waitForURL("**/oauth/authorize?**")
  assert.equal(requests.length, 2)
  const callback = new URL(requests[1].get("redirect_uri"))
  callback.search = new URLSearchParams({
    code: "fixture",
    state: requests[1].get("state"),
  })
  await page.goto(callback.href)
  const apply = page.getByRole("listitem").last().getByRole("button", { name: "申请云电脑" })
  await apply.waitFor()
  devices = [{ machine_id: machine, display_name: "离线测试设备", status: "offline" }]
  await page.reload()
  await page.getByText("离线测试设备").waitFor()
  await apply.click()
  await page.getByRole("dialog", { name: "申请云电脑" }).waitFor()
  assert.equal(requests.length, 2)

  await page.addInitScript(
    ({ user }) => {
      sessionStorage.setItem(
        "monkeyai.web.device-grant",
        JSON.stringify({
          user,
          token: "fixture",
          expiresAt: Date.now() + 600000,
          canReadSessions: true,
          canControlSessions:
            sessionStorage.getItem("fixture-readonly") !== "yes",
        })
      )
      const Native = window.WebSocket
      window.WebSocket = class extends Native {
        constructor(url, protocols) {
          if (!String(url).endsWith("/proxy/acp"))
            return new Native(url, protocols)
          if (protocols.join(" ") !== "monkeyai.v1 monkeyai.token.fixture")
            throw new Error("测试握手子协议不匹配")
          const socket = {
            protocol: "monkeyai.v1",
            readyState: 0,
            close() {
              this.readyState = 3
              this.onclose?.()
            },
            async send(frame) {
              const { id, method, params } = JSON.parse(frame)
              const result = await window.fixtureRPC(method, params)
              if (this.readyState !== 1) return
              this.onmessage({
                data: JSON.stringify({ jsonrpc: "2.0", id, result }),
              })
              if (method === "_monkeyai/session/queue")
                this.onmessage({
                  data: JSON.stringify({
                    jsonrpc: "2.0",
                    method: "_monkeyai/session/history_changed",
                    params: { sessionId: params.sessionId, eventSeq: 3 },
                  }),
                })
            },
          }
          window.fixtureSocket = socket
          queueMicrotask(() => {
            if (socket.readyState === 0) {
              socket.readyState = 1
              socket.onopen?.()
            }
          })
          return socket
        }
      }
    },
    { user }
  )
  await page.exposeFunction("fixtureRPC", (method, params) => {
    if (method === "initialize") return { protocolVersion: 1 }
    if (method === "session/list")
      return {
        sessions: [...messages.keys()].map((sessionId) => ({
          sessionId,
          title: sessionId === "existing" ? "已有任务" : "新任务",
          _meta: { projectId: projectFor.get(sessionId) },
        })),
      }
    if (method === "_monkeyai/projects/list")
      return [{ id: "p", cwd: "/fixture", name: "测试项目" }]
    if (method === "session/new") {
      writes.push({ method, params })
      const sessionId = "created-" + writes.length
      projectFor.set(sessionId, params._meta?.projectId)
      messages.set(sessionId, [])
      return { sessionId }
    }
    if (method === "_monkeyai/session/queue") {
      writes.push({ method, params })
      messages.get(params.sessionId).push(
        {
          id: params.id,
          role: "user",
          parts: [{ type: "text", text: params.text }],
        },
        {
          id: params.id + "-reply",
          role: "assistant",
          parts: [{ type: "text", text: "收到：" + params.text }],
        }
      )
      return { sessionId: params.sessionId, eventSeq: 3 }
    }
    assert.equal(method, "_monkeyai/session/subscribe")
    return {}
  })
  const url = origin + "/client/devices/" + machine
  const input = page.getByRole("textbox", { name: "任务内容" }),
    send = page.getByRole("button", { name: "发送", exact: true })
  await page.goto(url)
  await page.getByRole("button", { name: "已有任务" }).waitFor()
  await page.getByText("有什么任务要交给这台设备？", { exact: true }).waitFor()
  await page.getByRole("button", { name: "收起侧栏" }).click()
  await page.getByRole("button", { name: "展开侧栏" }).click()
  await page.getByRole("button", { name: "搜索项目和会话" }).click()
  const search = page.getByRole("combobox", { name: "搜索项目和会话" })
  await search.fill("不匹配的会话")
  await page.getByText("没有匹配的项目或会话。").waitFor()
  await search.press("Escape")
  await input.fill("第一条任务")
  await input.press("Shift+Enter")
  assert.equal(writes.length, 0)
  await input.press("Enter")
  await page.getByText("收到：第一条任务", { exact: true }).waitFor()
  assert.equal(writes[0].params.cwd, "")
  assert.equal(writes.length, 2)
  assert.equal(new URL(page.url()).searchParams.get("session"), "created-1")
  await page.getByRole("button", { name: "已有任务" }).click()
  await page.getByText("原有回复", { exact: true }).waitFor()
  await input.fill("保留草稿")
  await page.reload()
  await page.getByText("原有回复", { exact: true }).waitFor()
  assert.equal(await input.inputValue(), "保留草稿")
  await page.evaluate(() => window.fixtureSocket.close())
  await page.getByRole("button", { name: "重新连接" }).waitFor()
  assert.equal(await send.isDisabled(), true)
  assert.equal(await input.inputValue(), "保留草稿")
  await page.getByText("原有回复", { exact: true }).waitFor()
  await page.getByRole("button", { name: "重新连接" }).click()
  await page.waitForFunction(
    () => !document.querySelector('button[type="submit"]').disabled
  )
  assert.equal(writes.length, 2)
  await send.click()
  await page.getByText("收到：保留草稿", { exact: true }).waitFor()
  assert.equal(writes.length, 3)
  assert.equal(writes[2].params.sessionId, "existing")
  await page.getByRole("button", { name: "测试项目的项目操作" }).click()
  await page.getByRole("menuitem", { name: "新建任务" }).click()
  await page.getByText("工作区：测试项目", { exact: true }).waitFor()
  await input.fill("项目任务")
  await send.click()
  await page.getByText("收到：项目任务", { exact: true }).waitFor()
  assert.equal(writes[3].params.cwd, "/fixture")
  assert.equal(writes[3].params._meta.projectId, "p")
  await page
    .getByRole("combobox", { name: "选择工作区" })
    .waitFor({ state: "hidden" })
  await page.setViewportSize({ width: 390, height: 844 })
  const trigger = page.getByRole("button", { name: "项目和会话", exact: true })
  await trigger.click()
  const drawer = page.getByRole("dialog", { name: "项目和会话", exact: true })
  await drawer.waitFor()
  await drawer.getByRole("button", { name: "搜索项目和会话" }).click()
  await search.fill("/fixture")
  await page
    .getByRole("option", { name: /测试项目/ })
    .first()
    .waitFor()
  await search.press("Escape")
  await drawer
    .getByRole("button", { name: "新任务", exact: true })
    .filter({ visible: true })
    .first()
    .waitFor()
  await page.keyboard.press("Escape")
  await drawer.waitFor({ state: "hidden" })
  assert.equal(
    await trigger.evaluate((el) => el === document.activeElement),
    true
  )
  assert.ok(
    await page.evaluate(
      () => document.documentElement.scrollWidth <= innerWidth
    )
  )
  await input.fill("手机草稿")
  await input.press("Enter")
  assert.equal(await input.inputValue(), "手机草稿\n")
  assert.equal(writes.length, 5)
  await page.setViewportSize({ width: 1280, height: 800 })
  const projectToggle = page.getByRole("button", {
    name: "测试项目",
    exact: true,
  })
  const previous = page.url()
  await projectToggle.click()
  assert.equal(page.url(), previous)
  await page.keyboard.press("Control+k")
  await search.fill("新任务")
  const projectResult = page.getByRole("option", { name: /新任务.*测试项目/ })
  await projectResult.click()
  assert.equal(await projectToggle.getAttribute("aria-expanded"), "true")
  await page.getByRole("button", { name: "新建会话", exact: true }).click()
  await page.getByText("工作区：测试项目", { exact: true }).waitFor()
  assert.equal(writes.length, 5)
  await page.goto(previous)
  wrongTarget = true
  await page.reload()
  await page.getByText(/设备返回的会话与当前目标不符/).waitFor()
  await input.fill("不能发")
  assert.equal(await send.isDisabled(), true)
  wrongTarget = false
  writable = false
  await page.evaluate(() => sessionStorage.setItem("fixture-readonly", "yes"))
  await page.reload()
  await page.getByRole("button", { name: "授权访问会话" }).waitFor()
  await page.getByText("收到：项目任务", { exact: true }).waitFor()
  assert.equal(await send.isDisabled(), true)
  assert.equal(context.pages().length, 1)
  assert.deepEqual(pageErrors, [])
  console.log(
    "通过：同页新建、项目任务、旧会话续聊、刷新、断线草稿、重连不补发、目标隔离、只读授权。"
  )
} finally {
  await browser.close()
}
