import assert from "node:assert/strict"
import { readFile, stat } from "node:fs/promises"
import path from "node:path"
import { fileURLToPath } from "node:url"
import { chromium } from "playwright-core"
import JSZip from "jszip"

const dist = fileURLToPath(new URL("../dist/", import.meta.url))
const browser = await chromium.launch({
  executablePath: process.env.CHROME_BIN,
  args: ["--no-sandbox"],
})
try {
  for (const width of [390, 1440]) {
    const page = await browser.newPage({
      viewport: { width, height: 900 },
      locale: "zh-CN",
      reducedMotion: "reduce",
    })
    page.setDefaultTimeout(10000)
    let revision = 1,
      kind = "instance",
      config = { kind },
      mode = "online",
      tested = false
    const errors = []
    let session = null,
      published = 0,
      chunks = 0
    page.on("pageerror", (e) => errors.push(e.message))
    await page.route("**/*", async (route) => {
      const req = route.request(),
        p = new URL(req.url()).pathname
      const json = (body, status = 200) => route.fulfill({ json: body, status })
      if (p === "/api/admin/v1/settings/object-storage") {
        if (req.method() === "PUT") {
          const data = req.postDataJSON()
          assert.equal(data.revision, revision)
          assert(!("mode" in data))
          assert.equal(data.secret, "fixture-only")
          config = data.destination
          kind = config.kind
          revision++
        }
        return json({
          destination: config,
          has_secret: kind === "oss",
          revision,
        })
      }
      if (p === "/api/admin/v1/settings/object-storage/test") {
        tested = true
        return json({})
      }
      if (p === "/api/admin/v1/client-distribution/")
        return json({
          mode,
          revision,
          storage_kind: kind,
          previous: "",
          version: "",
        })
      if (p === "/api/admin/v1/client-distribution/mode") {
        const data = req.postDataJSON()
        assert.deepEqual(Object.keys(data).sort(), ["mode", "revision"])
        mode = data.mode
        revision++
        return json({})
      }
      const uploads = "/api/admin/v1/resource-import-uploads"
      if (p === "/api/admin/v1/resource-imports")
        return json({
          items: published
            ? [
                {
                  id: "fixture-release",
                  publisher: "test",
                  release_id: "v1",
                  version: 0,
                  status: "succeeded",
                  result_counts: {},
                  created_at: "2026-12-01T00:00:00Z",
                  client_release: { version: "1.2.3", targets: ["linux"] },
                },
              ]
            : [],
          next_cursor: null,
        })
      if (p === uploads) {
        if (req.method() === "GET")
          return json({ items: session ? [session] : [] })
        const { purpose, files } = req.postDataJSON()
        assert.equal(purpose, "client")
        session = {
          id: "fixture-upload",
          purpose,
          files,
          total_size: files[0].size,
          status: "uploading",
          chunks: [],
          chunk_size: 64 * 1024 * 1024,
          expires_at: "2028-01-01T00:00:00Z",
        }
        return json(session, 201)
      }
      if (p === uploads + "/fixture-upload/chunks/0") {
        chunks++
        session.chunks = [
          {
            index: 0,
            size: session.total_size,
            sha256: req.headers()["x-content-sha256"],
          },
        ]
        return route.fulfill({ status: 204 })
      }
      if (p === uploads + "/fixture-upload") return json(session)
      if (p === "/api/admin/v1/client-distribution/preview") {
        assert.equal(req.postDataJSON().upload_id, session.id)
        return json({
          publisher_id: "test",
          version: "1.2.3",
          targets: ["linux"],
          destination: kind,
          revision,
          package_sha256: "test-sha",
        })
      }
      if (p === "/api/admin/v1/client-distribution/publish") {
        assert.deepEqual(req.postDataJSON(), {
          upload_id: session.id,
          package_sha256: "test-sha",
          revision,
        })
        published++
        session = null
        return json({})
      }
      if (p.endsWith("/session"))
        return json({
          authenticated: true,
          user: {
            id: "fixture",
            name: "管理员",
            role: "admin",
            status: "active",
          },
        })
      if (p === "/api/auth/v1/branding")
        return json({ workspace_name: "测试团队", product_name: "测试产品" })
      if (p === "/api/admin/v1/settings") return json({ settings: [] })
      if (p.startsWith("/api/"))
        return json({
          items: [],
          groups: [],
          users: [],
          providers: [],
          value: { proxies: [] },
        })
      const candidate = path.resolve(dist, "." + p),
        file =
          candidate.startsWith(dist) &&
          (await stat(candidate)
            .then((s) => s.isFile())
            .catch(() => false))
            ? candidate
            : path.join(dist, "index.html")
      const types = {
        ".js": "text/javascript",
        ".css": "text/css",
        ".html": "text/html",
        ".woff2": "font/woff2",
        ".png": "image/png",
        ".svg": "image/svg+xml",
      }
      return route.fulfill({
        contentType: types[path.extname(file)],
        body: await readFile(file),
      })
    })
    await page.goto("http://localhost/admin/resources/imports")
    assert.equal(
      await page
        .getByRole("button", { name: "客户端分发", exact: true })
        .count(),
      0
    )
    await page.getByRole("button", { name: "导入资源包", exact: true }).click()
    let dialog = page.getByRole("dialog")
    await dialog.locator("summary").click()
    await dialog.getByText("实例默认存储", { exact: true }).waitFor()
    assert.equal(await dialog.locator("select,input[type=password]").count(), 0)
    await dialog.getByRole("link", { name: "前往系统设置" }).click()
    const card = page.locator("#object-storage")
    await card.getByRole("button", { name: "配置", exact: true }).click()
    dialog = page.getByRole("dialog")
    await dialog.getByRole("combobox").click()
    await page.getByRole("option", { name: "第三方 OSS" }).click()
    for (const [key, value] of Object.entries({
      endpoint: "https://storage.example.test",
      region: "us-east-1",
      bucket: "client-packages",
      prefix: "releases",
      access_key: "example",
      download_root: "https://download.example.test/releases/",
      secret: "fixture-only",
    }))
      await dialog.locator("#oss-" + key).fill(value)
    assert(await dialog.evaluate((e) => e.scrollWidth <= e.clientWidth + 1))
    await dialog.getByRole("button", { name: "保存", exact: true }).click()
    await card.getByText("client-packages").waitFor()
    await card.getByRole("button", { name: "测试已保存的连接" }).click()
    await page
      .getByText("连接正常，已验证写入、匿名下载和断点续传", { exact: true })
      .first()
      .waitFor()
    assert(tested)
    await page.goto("http://localhost/admin/resources/imports")
    await page.getByRole("button", { name: "导入资源包", exact: true }).click()
    dialog = page.getByRole("dialog")
    await dialog.locator("summary").click()
    await dialog.getByText("第三方 OSS", { exact: true }).waitFor()
    await dialog.getByRole("combobox").click()
    await page.getByRole("option", { name: "实例离线源" }).click()
    await dialog.getByRole("button", { name: "保存", exact: true }).click()
    await dialog.getByText("设置已保存").waitFor()
    assert.equal(mode, "offline")
    assert.equal(await dialog.locator("input[type=password],select").count(), 0)
    const zip = new JSZip()
    zip.file(
      "manifest.json",
      JSON.stringify({ client_dist: { version: "1.2.3" } })
    )
    await dialog
      .locator("input[type=file]:not([webkitdirectory])")
      .setInputFiles({
        name: "fixture.zip",
        mimeType: "application/zip",
        buffer: await zip.generateAsync({
          type: "nodebuffer",
          compression: "DEFLATE",
        }),
      })
    await dialog
      .getByRole("button", { name: "上传并预览", exact: true })
      .click()
    await dialog
      .getByRole("button", { name: "确认发布", exact: true })
      .waitFor()
    assert.equal(published, 0)
    assert.equal(chunks, 1)
    await dialog.getByRole("button", { name: "稍后继续", exact: true }).click()
    await page.getByRole("button", { name: /继续(上传|确认)/ }).click()
    await dialog
      .getByRole("button", { name: "解析并预览", exact: true })
      .click()
    await dialog.getByRole("button", { name: "确认发布", exact: true }).click()
    await dialog.getByText("发布成功", { exact: true }).waitFor()
    assert.equal(published, 1)
    assert.equal(chunks, 1)
    assert(await dialog.evaluate((e) => e.scrollWidth <= e.clientWidth + 1))
    assert.deepEqual(errors, [])
    await page.keyboard.press("Escape")
    const row = page.getByRole("row").filter({ hasText: "客户端资源包" })
    await row.getByText("1.2.3", { exact: true }).waitFor()
    assert.match(await row.innerText(), /test.*linux/)
    await page.close()
    console.log(
      width + "px：系统存储保存与连接测试、分发模式切换、弹窗无横向溢出均通过"
    )
  }
} finally {
  await browser.close()
}
