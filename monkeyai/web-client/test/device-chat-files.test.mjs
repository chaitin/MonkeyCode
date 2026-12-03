import assert from "node:assert/strict"
import test from "node:test"
import { readHistory } from "../src/lib/device-workspace.ts"
import { resolveChatFile } from "../src/lib/device-chat-files.ts"

const ref = { serverId: "server", userId: "user", machineId: "device", sessionId: "s", path: "项目/说明.pdf" }
const file = { id: "file", kind: "file", title: "使用说明", target: "/work/项目/说明.pdf", fileRef: ref }
test("消息附件保留源引用；交付文件按轮次和修订去重，不从普通文本提取卡片", async () => {
  const history = async () => ({ session: { id: "s" }, messages: [
    { id: "u", turnId: "t", role: "user", parts: [{ type: "file", name: "说明.pdf", uri: file.target, fileRef: ref }] },
    { id: "a", turnId: "t", role: "assistant", parts: [{ type: "text", text: "完成" }] },
    { id: "b", turnId: "other", role: "assistant", parts: [{ type: "text", text: file.target }] },
  ], deliveries: [
    { id: "d", turnId: "t", revision: 2, items: [file, file] },
    { id: "d", turnId: "t", revision: 1, items: [{ ...file, title: "过期标题" }] },
  ] })
  const { messages: [u, a, b] } = await readHistory({ history }, "s")
  assert.deepEqual(u.parts[0].file.fileRef, ref)
  assert.equal(u.delivered, undefined)
  assert.deepEqual(a.delivered.map(item => item.title), ["使用说明"])
  assert.equal(b.delivered, undefined)
})

test("卡片打开前由设备解析相对路径，不接受跨会话或跨设备引用", async () => {
  let calls = 0
  const channel = { download() {}, request: async (method, params) => {
    calls++
    assert.equal(method, "_monkeyai/workspace/resolve")
    assert.deepEqual(params, { sessionId: "s", paths: [ref.path] })
    return { sessionId: "s", items: [{ input: ref.path, status: "resolved", kind: "file", path: ref.path, fileRef: ref }] }
  } }
  assert.equal(await resolveChatFile(channel, "s", file), ref.path)
  await assert.rejects(resolveChatFile(channel, "other", file), /不属于当前会话/)
  assert.equal(calls, 1)
  await assert.rejects(resolveChatFile(channel, "s", { ...file, fileRef: { ...ref, machineId: "other" } }), /设备不匹配/)
})

test("历史附件没有 fileRef 时仍需解析，找不到或路径越界均不可打开", async () => {
  const item = { ...file, fileRef: undefined }
  const channel = (row) => ({ download() {}, request: async () => ({ sessionId: "s", items: [{ input: file.target, ...row }] }) })
  await assert.rejects(resolveChatFile(channel({ status: "missing" }), "s", item), /不存在/)
  await assert.rejects(resolveChatFile(channel({ status: "resolved", kind: "file", path: "../说明.pdf" }), "s", item), /相对路径/)
  assert.equal(await resolveChatFile(channel({ status: "resolved", kind: "file", path: ref.path }), "s", item), ref.path)
})
