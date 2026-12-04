import test from "node:test"
import assert from "node:assert/strict"
import { createHash } from "node:crypto"
import { uploadLimits, uploadFile } from "../src/lib/device-uploads.ts"
import {
  composerDrafts,
  draftKey,
} from "../src/pages/client/composer-drafts.ts"

function fixture(fault) {
  let slot
  const calls = [],
    bytes = []
  const transport = {
    user: "u",
    machine: "m",
    limits: { maxFileBytes: 64, maxChunkBytes: 2 },
    rpc: async (m, p) => {
      calls.push(m)
      if (m.endsWith("/cancel")) return {}
      if (m.endsWith("/create"))
        slot = {
          ...p,
          target: {
            userId: "u",
            machineId: fault === "target" ? "other" : "m",
          },
        }
      if (m.endsWith("/complete")) {
        assert.equal(p.sessionId, "s")
        assert.equal(p.uploadId, slot.uploadId)
        assert.ok(p._meta.operationId)
        return {
          ...slot,
          state: "completed",
          offset: slot.size,
          sha256: fault === "digest" ? "other" : slot.sha256,
        }
      }
      return { ...slot, state: "uploading", offset: 0 }
    },
    chunk: async (id, s, offset, body) => {
      assert.equal(s, "s")
      assert.equal(id, slot.uploadId)
      assert.equal(offset, bytes.length)
      bytes.push(...new Uint8Array(await body.arrayBuffer()))
      return new Response(null, {
        status: 204,
        headers: {
          "Upload-Offset": String(fault === "offset" ? 99 : bytes.length),
          "Upload-Length": String(slot.size),
        },
      })
    },
  }
  return { transport, bytes, calls, slot: () => slot }
}
test("附件逐块传到当前会话，确认摘要后才返回 uploadId", async () => {
  const f = fixture(),
    result = await uploadFile(
      f.transport,
      "s",
      new File(["hello"], "说明.txt"),
      () => {}
    )
  assert.equal(Buffer.from(f.bytes).toString(), "hello")
  assert.equal(
    f.slot().sha256,
    createHash("sha256").update("hello").digest("hex")
  )
  assert.deepEqual(result, { name: "说明.txt", uploadId: f.slot().uploadId })
  for (const fault of ["target", "offset", "digest"]) {
    const f = fixture(fault)
    await assert.rejects(
      uploadFile(f.transport, "s", new File(["hello"], "说明.txt"), () => {})
    )
    assert.ok(f.calls.at(-1).endsWith("/cancel"))
    if (fault === "target") assert.equal(f.bytes.length, 0)
  }
  assert.equal(uploadLimits({}), undefined)
  assert.equal(
    uploadLimits({
      agentCapabilities: {
        _meta: { uploads: { version: 1, maxFileBytes: 64, maxChunkBytes: 0 } },
      },
    }),
    undefined
  )
})
test("仅附件发送收不到回执时保留待核对的原文件，不转成可自动重发的空草稿", () => {
  const d = composerDrafts(),
    key = draftKey("u", "m", "s", ""),
    files = [
      { id: "a", name: "说明.txt", size: 1, file: new File(["a"], "说明.txt") },
    ]
  d.begin(key, "", [], files)
  d.settle(key, false)
  assert.equal(d.read(key).pending, "")
  assert.equal(d.read(key).pendingFiles[0].file, files[0].file)
  d.settle(key, true)
  assert.equal(d.read(key).pendingFiles, undefined)
})
