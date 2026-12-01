import assert from "node:assert/strict"
import { readFile, stat } from "node:fs/promises"
import path from "node:path"
import { fileURLToPath } from "node:url"
import { chromium } from "playwright-core"

const executablePath = process.env.CHROME_BIN
if (!executablePath) {
  throw new Error(
    "请设置 CHROME_BIN，指向待验证的 Chrome/Chromium 可执行文件；先执行 pnpm build"
  )
}
const dist = fileURLToPath(new URL("../dist/", import.meta.url))
const browser = await chromium.launch({
  executablePath,
  args: ["--no-sandbox", "--disable-dev-shm-usage"],
})

try {
  const page = await browser.newPage({
    viewport: { width: 1440, height: 1000 },
    locale: "zh-CN",
  })
  const errors = []
  let savedKnowledgeModel = null
  let batchRestudyCheck = false
  const restudyRequests = []
  let documentRequests = 0
  let checkStaleDocuments = false
  const pendingDocuments = []
  let documentRequested = () => {}
  page.on("pageerror", (error) => errors.push(error.message))
  await page.route("**/*", async (route) => {
    const url = new URL(route.request().url())
    const pathname = url.pathname
    if (pathname.startsWith("/api/")) {
      let body = {}
      if (pathname.endsWith("/session")) {
        body = {
          authenticated: true,
          user: {
            id: "admin",
            name: "管理员",
            email: "admin@example.com",
            role: "admin",
            status: "active",
          },
        }
      } else if (pathname.endsWith("/branding")) {
        body = { product_name: "MonkeyAI" }
      } else if (pathname.endsWith("/license/status")) {
        body = { state: "valid" }
      } else if (pathname === "/api/admin/v1/kb-models") {
        body = {items: []}
      } else if (pathname === "/api/admin/v1/kb-models/embedding") {
        savedKnowledgeModel = route.request().postDataJSON()
        body = {...savedKnowledgeModel, api_key: undefined, id: "configured", kind: "embedding", updated_at: "2026-12-01T00:00:00Z", api_key_configured: true, embedding_config: {dimension: 3}}
      } else if (pathname.endsWith("/settings")) {
        body = { settings: [] }
      } else if (pathname.endsWith("/resources/authorization-subjects")) {
        body = { groups: [], users: [] }
      } else if (pathname.endsWith("/tags")) {
        body = { items: [] }
      } else if (pathname === "/api/admin/v1/models") {
        body = {
          models: [
            {
              id: "22222222-2222-4222-8222-222222222222",
              display_name: "Embedding Regression",
              model_id: "embedding-primary",
              kind: "embedding",
              enabled: true,
            },
            {
              id: "33333333-3333-4333-8333-333333333333",
              display_name: "",
              model_id: "embedding-fallback",
              kind: "embedding",
              enabled: true,
            },
          ],
        }
      } else if (pathname === "/api/admin/v1/kb") {
        body = {
          items: [
            {
              id: "11111111-1111-4111-8111-111111111111",
              name: "测试知识库",
              description: "测试描述",
              ownership_type: "system",
              enabled: true,
              revision: 1,
              embedding_model_id: "22222222-2222-4222-8222-222222222222",
              embedding_dimension: 1024,
              document_count: 0,
              learned_count: 0,
              grants: [],
              tags: [],
              updated_at: "2026-11-05T00:00:00Z",
              user: {
                id: "admin",
                name: "管理员",
                email: "admin@example.com",
              },
            },
          ],
          next_cursor: "",
        }
        if (checkStaleDocuments) {
          body.items.push({
            ...body.items[0],
            id: "44444444-4444-4444-8444-444444444444",
            name: "第二知识库",
          })
        }
      } else if (/^\/api\/admin\/v1\/kb\/[^/]+$/.test(pathname)) {
        body = { id: pathname.split("/").at(-1), ownership_type: "system", name: "测试知识库", description: "测试描述", grants: [], tags: [], revision: 1 }
      } else if (pathname.endsWith("/documents/restudy")) {
        const payload = route.request().postDataJSON()
        restudyRequests.push(payload)
        return route.fulfill({ status: 202, json: { succeeded: payload.ids, failed: [] } })
      } else if (pathname.includes("/documents")) {
        if (batchRestudyCheck) return route.fulfill({ json: { items: [
          { id: "batch-doc", kb_id: "11111111-1111-4111-8111-111111111111", title: "批量学习文档", node_type: "document", source_type: "text", status: "failed", size_bytes: 10, chunk_count: 0, updated_at: "2026-11-05T00:00:00Z" },
        ] } })
        documentRequests++
        if (checkStaleDocuments) {
          pendingDocuments.push(route)
          documentRequested()
          return
        }
        body = { items: [] }
      }
      return route.fulfill({ json: body })
    }

    const requested = path.resolve(dist, `.${pathname}`)
    const exists =
      requested.startsWith(dist) &&
      (await stat(requested)
        .then((entry) => entry.isFile())
        .catch(() => false))
    const file = exists ? requested : path.join(dist, "index.html")
    const types = {
      ".html": "text/html",
      ".js": "text/javascript",
      ".css": "text/css",
      ".png": "image/png",
      ".webp": "image/webp",
      ".woff2": "font/woff2",
    }
    return route.fulfill({
      contentType: types[path.extname(file)] || "application/octet-stream",
      body: await readFile(file),
    })
  })

  await page.goto("http://admin.test/admin/resources/kb", {
    waitUntil: "networkidle",
  })
  await page.getByRole("button", {name: "模型配置", exact: true}).click()
  await page.getByRole("tab", {name: "向量模型", exact: true}).click()
  await page.locator("#kb-model-name").fill("embedding-new")
  await page.locator("#kb-model-url").fill("https://example.test/v1")
  await page.locator("#kb-model-key").fill("test-secret")
  await page.getByRole("button", {name: "保存", exact: true}).click()
  await page.getByRole("dialog").waitFor({ state: "hidden" })
  assert.equal(savedKnowledgeModel.model_id, "embedding-new")
  assert.equal(savedKnowledgeModel.enabled, true)
  assert.equal("revision" in savedKnowledgeModel, false)
  assert.equal(savedKnowledgeModel.protocol, "openai_embeddings")
  await page.getByText("测试知识库", { exact: true }).click()
  await page.waitForURL("**/kb/11111111-1111-4111-8111-111111111111")
  await page.getByRole("button", { name: "修改信息", exact: true }).waitFor()
  assert.equal(await page.getByRole("dialog").count(), 0)
  assert.equal(documentRequests, 1)
  await page.getByRole("button", { name: "修改信息", exact: true }).click()
  await page.getByRole("dialog").waitFor()
  assert.equal(await page.locator("#kb-embedding-model").count(), 0)
  await page.keyboard.press("Escape")
  await page.getByRole("dialog").waitFor({ state: "hidden" })
  await page.getByRole("button", { name: "创建文档", exact: true }).click()
  const documentBody = page.locator("#kb-document-body")
  const contentDialog = page.getByRole("dialog").filter({ has: documentBody })
  const longContent = `![image](https://example.com/${"a".repeat(10000)}.png)`
  for (const width of [1440, 932, 375]) {
    await page.setViewportSize({ width, height: 1000 })
    await page.waitForTimeout(300)
    await documentBody.fill("短文本")
    const initialWidth = (await documentBody.boundingBox()).width
    await documentBody.fill(longContent)
    await page.waitForTimeout(100)
    const dimensions = await contentDialog.evaluate((dialog) => {
      const textarea = dialog.querySelector("textarea")
      const bounds = dialog.getBoundingClientRect()
      const inputBounds = textarea.getBoundingClientRect()
      return {
        left: bounds.left,
        right: bounds.right,
        width: inputBounds.width,
        contained: inputBounds.left >= bounds.left && inputBounds.right <= bounds.right,
        dialogOverflow: dialog.scrollWidth - dialog.clientWidth,
        inputOverflow: textarea.scrollWidth - textarea.clientWidth,
      }
    })
    assert.ok(
      Math.abs(dimensions.width - initialWidth) <= 1,
      `长文本不应撑宽输入框: ${JSON.stringify({ viewport: width, initialWidth, ...dimensions })}`
    )
    assert.ok(dimensions.left >= 0 && dimensions.right <= width, "弹窗应在视口内")
    assert.ok(dimensions.contained, "输入框应在弹窗内")
    assert.ok(dimensions.dialogOverflow <= 1, "弹窗不应横向溢出")
    assert.ok(dimensions.inputOverflow <= 1, "连续长字符串应在输入框内换行")
    assert.equal(await documentBody.inputValue(), longContent)
  }
  await page.keyboard.press("Escape")
  batchRestudyCheck = true
  await page.setViewportSize({ width: 1440, height: 1000 })
  await page.reload({ waitUntil: "networkidle" })
  await page.getByRole("button", { name: "批量操作", exact: true }).click()
  const restudyButton = page.getByRole("button", { name: "重新学习", exact: true })
  assert.equal(await restudyButton.isDisabled(), true)
  await page.getByRole("checkbox", { name: "批量学习文档", exact: true }).click()
  await restudyButton.click()
  await page.getByRole("button", { name: "批量操作", exact: true }).waitFor()
  assert.deepEqual(restudyRequests, [{ ids: ["batch-doc"] }])
  batchRestudyCheck = false

  // Keep A pending, switch to B, then deliver A after B has rendered.
  checkStaleDocuments = true
  await page.setViewportSize({ width: 1440, height: 1000 })
  await page.goto("http://admin.test/admin/resources/kb", {
    waitUntil: "networkidle",
  })
  const firstRequest = new Promise((resolve) => { documentRequested = resolve })
  await page.getByText("测试知识库", { exact: true }).click()
  await firstRequest
  await page.goBack({ waitUntil: "domcontentloaded" })
  const secondRequest = new Promise((resolve) => { documentRequested = resolve })
  await page.getByText("第二知识库", { exact: true }).click()
  await secondRequest
  const document = (id, kbId, title) => ({
    id, kb_id: kbId, title, content: "content", source_type: "text",
    status: "learned", size_bytes: 7, chunk_count: 1,
    created_at: "2026-11-05T00:00:00Z", updated_at: "2026-11-05T00:00:00Z",
  })
  await pendingDocuments[1].fulfill({ json: { items: [document(
    "doc-b", "44444444-4444-4444-8444-444444444444", "当前文档 B"
  )] } })
  await page.getByText("当前文档 B", { exact: true }).waitFor()
  await pendingDocuments[0].fulfill({ json: { items: [document(
    "doc-a", "11111111-1111-4111-8111-111111111111", "旧文档 A"
  )] } }).catch(() => {}) // Chrome may already have canceled the request.
  await page.waitForTimeout(200)
  assert.equal(await page.getByText("当前文档 B", { exact: true }).count(), 1)
  assert.equal(await page.getByText("旧文档 A", { exact: true }).count(), 0)
  checkStaleDocuments = false
  const imports = []
  let imageImport = false
  await page.route("**/imports/*", async (route) => {
    const operation = new URL(route.request().url()).pathname.split("/").at(-1)
    if (operation === "models") return route.fulfill({ json: { items: [{ id: "vision", display_name: "Vision Test" }] } })
    imports.push(operation)
    if (operation === "upload") {
      assert.match(route.request().headers()["content-type"], /multipart/)
      assert.ok(route.request().postDataBuffer().includes(Buffer.from([0, 255, 128])))
      const bytes = route.request().postDataBuffer().toString()
      if (imageImport) assert.match(bytes, /name="model_id"\r\n\r\nvision/)
      return route.fulfill({ json: imageImport
        ? { status: "completed", document_id: "created-image", import_context: "import", file_type: "jpg" }
        : { status: "pending", task_context: "task", import_context: "import", file_type: "pdf" } })
    }
    assert.equal(operation, "query")
    assert.equal(route.request().postDataJSON().task_context, "task")
    return route.fulfill({ json: { status: "completed", document_id: "created" } })
  })
  await page.getByRole("button", { name: "创建文档", exact: true }).click()
  await page.getByRole("tab", { name: "文件", exact: true }).click()
  await page.locator("#kb-document-file").setInputFiles({ name: "file.pdf", mimeType: "application/pdf", buffer: Buffer.from([0, 255, 128]) })
  await page.getByRole("button", { name: "添加并学习", exact: true }).click()
  await page.getByRole("dialog").waitFor({ state: "hidden" })
  assert.deepEqual(imports, ["upload", "query"])
  imageImport = true; imports.length = 0
  await page.getByRole("button", { name: "创建文档", exact: true }).click()
  await page.getByRole("tab", { name: "文件", exact: true }).click()
  await page.locator("#kb-document-file").setInputFiles({ name: "photo.JPEG", mimeType: "image/jpeg", buffer: Buffer.from([0, 255, 128]) })
  await page.getByRole("combobox", { name: "图片描述模型" }).click()
  await page.getByRole("option", { name: "Vision Test" }).click()
  await page.getByRole("button", { name: "添加并学习", exact: true }).click()
  await page.getByRole("dialog").waitFor({ state: "hidden" })
  assert.deepEqual(imports, ["upload"])

  assert.deepEqual(errors, [])
  console.log("knowledge base detail regression check passed")
} finally {
  await browser.close()
}
