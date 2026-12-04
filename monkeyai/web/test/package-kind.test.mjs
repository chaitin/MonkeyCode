import assert from "node:assert/strict"
import { test } from "node:test"
import JSZip from "jszip"
import { createUpload, validateSelection } from "../src/lib/resource-upload.ts"
import { isClientPackage } from "../src/lib/package-kind.ts"

async function archive(entries, name = "same.zip") {
  const zip = new JSZip()
  for (const [key, data] of Object.entries(entries))
    zip.file(key, JSON.stringify(data))
  return new File(
    [await zip.generateAsync({ type: "uint8array", compression: "DEFLATE" })],
    name
  )
}
test("同名 ZIP 根据根清单创建正确类型的会话", async (t) => {
  const purposes = []
  t.mock.method(globalThis, "fetch", async (path, init) => {
    assert.equal(path, "/api/admin/v1/resource-import-uploads")
    purposes.push(JSON.parse(init.body).purpose)
    return Response.json({})
  })
  for (const entries of [
    { "manifest.json": { client_dist: {} } },
    { "manifest.json": { version: 1 } },
    { "release.json": {}, "nested/manifest.json": { client_dist: {} } },
  ])
    await createUpload([await archive(entries)], new AbortController().signal)
  assert.deepEqual(purposes, ["client", "resources", "resources"])
})
test("普通包超过 2 GiB 不冒充客户端包；两种包都受各自上限约束", async () => {
  const file = await archive({ "manifest.json": { version: 1 } })

  assert.doesNotThrow(() =>
    validateSelection([{ name: "client.zip", size: 2 ** 31 + 1 }])
  )
  assert.throws(
    () => validateSelection([{ name: "client.zip", size: 6 * 1024 ** 3 + 1 }]),
    /6 GiB/
  )
  assert.throws(
    () => validateSelection([{ name: "a.zip.001", size: 2 ** 31 + 1 }]),
    /2 GiB/
  )
  assert.equal(await isClientPackage(file, new AbortController().signal), false)
})
test("损坏的根清单不会创建上传任务", async (t) => {
  const zip = new JSZip()
  zip.file("manifest.json", "{bad")
  const file = new File(
    [await zip.generateAsync({ type: "uint8array" })],
    "invalid.zip"
  )
  const fetch = t.mock.method(globalThis, "fetch")
  await assert.rejects(
    createUpload([file], new AbortController().signal),
    /清单/
  )
  assert.equal(fetch.mock.callCount(), 0)
})

test("大清单或超大中央目录不会阻止普通包进入原有上传流程", async (t) => {
  const purposes = []
  t.mock.method(globalThis, "fetch", async (_path, init) => {
    purposes.push(JSON.parse(init.body).purpose)
    return Response.json({})
  })
  const largeManifest = await archive({
    "manifest.json": { description: "a".repeat(16 * 1024 ** 2) },
  })
  await createUpload([largeManifest], new AbortController().signal)
  const zip = new JSZip()
  zip.file("manifest.json", "{}")
  const comment = "x".repeat(65000)
  for (let i = 0; i < 520; i++) zip.file(String(i), "", { comment })
  const largeDirectory = new File(
    [await zip.generateAsync({ type: "uint8array" })],
    "regular.zip"
  )
  await createUpload([largeDirectory], new AbortController().signal)
  assert.deepEqual(purposes, ["resources", "resources"])
})
