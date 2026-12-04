// 打包并注入真实组件，不启动服务，不访问设备。
import assert from "node:assert/strict"
import { build } from "vite"
import { chromium } from "playwright-core"
const bundle = await build({
  publicDir: false,
  build: {
    write: false,
    lib: {
      entry: "scripts/fixtures/chat-flow.jsx",
      formats: ["iife"],
      name: "ChatFixture",
    },
  },
  define: { "process.env.NODE_ENV": JSON.stringify("production") },
})
const output = (Array.isArray(bundle) ? bundle[0] : bundle).output
const browser = await chromium.launch({
  executablePath: process.env.CHROME_BIN,
})
try {
  const page = await browser.newPage({ viewport: { width: 650, height: 640 } })
  let release, requested
  const pending = new Promise((r) => {
      release = r
    }),
    started = new Promise((r) => {
      requested = r
    })
  await page.exposeFunction("waitOlder", () => {
    requested()
    return pending
  })
  await page.setContent(
    '<div id="root" style="display:flex;height:580px"></div>'
  )
  for (const asset of output)
    if (asset.type === "asset" && asset.fileName.endsWith(".css"))
      await page.addStyleTag({ content: asset.source })
  for (const chunk of output)
    if (chunk.type === "chunk") await page.addScriptTag({ content: chunk.code })
  const view = page.getByRole("region", { name: "会话消息" }),
    active = page.locator('[data-message-id="active"]')
  await active.waitFor()
  await page.getByRole("heading", { name: "最终答复" }).waitFor()
  assert.ok(await page.locator("pre .hljs-keyword").count())
  assert.equal(await page.getByText("先查记录").isVisible(), false)
  const historyToggle = page
    .locator('[data-message-id="reply"]')
    .getByRole("button", { name: "执行过程" })
  await historyToggle.click()
  await page.getByText("先查记录").waitFor()
  assert.equal(await historyToggle.getAttribute("aria-expanded"), "true")
  const batch = page.locator("details.dc-record").filter({
    has: page.locator("summary > .dc-step-label", { hasText: "批量执行" }),
  })
  const child = batch
    .locator(".dc-program-steps summary")
    .filter({ hasText: "查看任务结果" })
  await child.focus()
  const empty = batch.getByRole("button", { name: /Read/ })
  assert.ok(await empty.isDisabled())
  assert.equal(await empty.locator(".dc-chevron").count(), 0)
  const failed = page.locator("summary").filter({ hasText: "失败子调用" })
  assert.match(await failed.textContent(), /失败子调用失败/)
  assert.equal(
    await failed.evaluate((el) => el.parentElement.dataset.status),
    "failed"
  )
  await page.keyboard.press("Enter")
  await batch.getByText("子任务结果").waitFor()
  assert.equal(
    await child.evaluate((el) => getComputedStyle(el).outlineStyle),
    "solid"
  )
  await historyToggle.click()
  await page.getByText("先查记录").waitFor({ state: "hidden" })
  assert.ok(
    await page.getByText("记录缺失", { exact: false }).first().isVisible()
  )
  assert.ok(await page.getByText("用时 3秒").isVisible())
  const stamp = page.locator('[data-message-id="reply"] time')
  await stamp.hover()
  await page
    .locator('[data-slot="tooltip-content"]')
    .filter({ hasText: /1970/ })
    .waitFor({ timeout: 5000 })
  await page.keyboard.press("Escape")
  await active.locator("summary").click()
  await active.getByText("已读取部分内容").waitFor()
  if (process.env.CHAT_FLOW_SCREENSHOT)
    await view.screenshot({ path: process.env.CHAT_FLOW_SCREENSHOT })
  await page.evaluate(() => window.connect(false))
  await active.getByText("上次同步时：执行中").waitFor()
  assert.ok(await active.getByText("已读取部分内容").isVisible())
  await page.evaluate(() => window.connect(true))
  await active.getByText("执行中", { exact: true }).waitFor()
  assert.ok(await active.getByText("已读取部分内容").isVisible())
  await view.evaluate((el) => {
    el.scrollTop = 100
  })
  await Promise.race([
    started,
    page.waitForFunction(
      () => !!document.querySelector('[data-message-id="early"]'),
      null,
      { timeout: 5000 }
    ),
  ])
  const row = page.locator('[data-message-id="1"]'),
    top = async () => (await row.boundingBox()).y,
    before = await top()
  release()
  await page.locator('[data-message-id="early"]').waitFor()
  assert.ok(Math.abs((await top()) - before) < 2, "前插消息后阅读位置改变")
  await page.evaluate(() => window.append())
  await page.locator('[data-message-id="new"]').waitFor()
  assert.ok(Math.abs((await top()) - before) < 2, "新回复抢滚动")
  await page.evaluate(() => window.connect(false))
  await page.getByText("连接已断开，显示上次同步的记录。").waitFor()
  await page.evaluate(() => {
    window.advanceOffline()
    window.connect(true)
  })
  await page
    .getByRole("alert")
    .filter({ hasText: "设备报告的会话错误" })
    .waitFor()
  assert.deepEqual(
    await page
      .locator('[data-message-id^="gap-"]')
      .evaluateAll((rows) => rows.map((row) => row.dataset.messageId)),
    Array.from({ length: 75 }, (_, i) => "gap-" + i)
  )
  assert.ok(Math.abs((await top()) - before) < 2, "重连补多页后阅读位置改变")
  await page.getByRole("button", { name: "回到最新消息" }).click()
  assert.ok(
    await view.evaluate(
      (el) => el.scrollHeight - el.clientHeight - el.scrollTop < 2
    )
  )
  await page.setViewportSize({ width: 390, height: 700 })
  const user = page.getByRole("article", { name: "你" }).last()
  await user.getByRole("button", { name: "展开消息" }).click()
  assert.match(await user.innerText(), /最后一行/)
  assert.ok(
    await view.evaluate((el) => el.scrollWidth <= el.clientWidth),
    "窄屏出现横向溢出"
  )
  await user.getByRole("button", { name: "收起消息" }).click()
  console.log(
    "通过：代码高亮、过程折叠、错误和用时、断线重连、自动前插锚定、新回复不抢滚动。"
  )
} finally {
  await browser.close()
}
