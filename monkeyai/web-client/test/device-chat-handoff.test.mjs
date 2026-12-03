import test from "node:test"
import assert from "node:assert/strict"
import { readHistory } from "../src/lib/device-workspace.ts"
import {
  chatTimeline, queueForChat, readDeviceQueue, readQueueRow, reconcileChatArrival,
} from "../src/pages/client/device-queue-row.ts"
import { atChatBottom, followChatBottom } from "../src/pages/client/device-chat-scroll.ts"

const at = Date.UTC(2026, 4, 10, 12)
const text = "这是一条会折叠的长消息。".repeat(22)
const item = (id, extra = {}) => ({ id, text, ...extra })
const arrival = (id, extra = {}) => ({ id, at, optimistic: true, preview: readQueueRow(item(id), {}), ...extra })
const snapshot = (eventSeq, messages, fields = {}) => readDeviceQueue({
  sessionId: "s", eventSeq, queue: { paused: false, messages, ...fields },
}, "s")
const history = async (messages) => (await readHistory({ history: async () => ({
  session: { id: "s" }, messages,
}) }, "s")).messages
const record = (id, extra = {}) => ({ id, at, role: "user", parts: [{ type: "text", text }], ...extra })

test("一条直发在本地、回执、提交位、空队列和正式历史中始终只占原来那一行", async () => {
  const prior = await history([record("old"), record("reply", { role: "assistant" })])
  let a = arrival("a"), links = new Map()
  function frame(q, messages = prior, arrivals = [a]) {
    const view = queueForChat(q, arrivals, [])
    if (arrivals.length) a = reconcileChatArrival(a, { ...view, previews: view.queue.previews })
    const next = chatTimeline(messages, view.queue.previews, arrivals.length ? [a] : [], view.waiting, links)
    links = next.links
    assert.deepEqual(view.waiting, [])
    assert.deepEqual(next.rows.map(r => r.key), ["history:old", "history:reply", "queue:a"])
    const last = next.rows.at(-1)
    assert.equal(last.message.at, at)
    assert.deepEqual(last.message.parts, [{ type: "text", text }])
    return last
  }
  assert.equal(frame(snapshot(1, [])).preview.id, "a")
  a = { ...a, receiptSeq: 4 }
  frame(snapshot(2, [item("a")]))
  frame(snapshot(3, [item("a")], { submittingId: "a" }))
  frame(snapshot(4, [item("a")], { submittingId: "a", submittingMessageId: "echo" }))
  frame(snapshot(5, []))
  // 历史先给了编号但还没有能显示的消息体，也不能让气泡消失。
  frame(snapshot(5, []), [...prior, ...await history([record("echo", { parts: [] })])])
  const landed = [...prior, ...await history([record("echo")])]
  assert.equal(frame(snapshot(5, []), landed).message.id, "echo")
  assert.equal(frame(snapshot(6, []), landed, []).preview, undefined)
})

test("历史比回执早、两条正文相同也不串行，引用与附件跟着各自的消息", async () => {
  const quote = { sessionId: "s", messageId: "source", at, role: "assistant", text: "原文" }
  const local = item("b", { quote, attachments: [{ name: "资料.pdf" }] })
  const arrivals = [arrival("a"), arrival("b", { preview: readQueueRow(local, {}) })]
  const landedA = await history([record("echo1", { queueMessageId: "a" })])
  const first = chatTimeline(landedA, [], arrivals, [], new Map())
  assert.deepEqual([...first.landed], ["a"])
  assert.deepEqual(first.rows.map(r => r.key), ["queue:a", "queue:b"])
  const preview = first.rows[1].message
  assert.equal(preview.parts.find(p => p.type === "file").file.target, "")
  const landedB = await history([record("echo2", { queueMessageId: "b", quote, parts: [
    { type: "file", name: "资料.pdf", uri: "files/doc.pdf" }, { type: "text", text },
  ] })])
  const final = chatTimeline([...landedA, ...landedB], [arrivals[1].preview], [], [], first.links)
  assert.deepEqual(final.rows.map(r => r.key), ["queue:a", "queue:b"])
  assert.deepEqual(final.rows[1].message.references, preview.references)
  assert.equal(final.rows[1].message.parts.find(p => p.type === "file").file.target, "files/doc.pdf")
})

test("权威等待、编辑和结果未确认都留在队列；移除真排队项不留下气泡", () => {
  const a = arrival("a", { receiptSeq: 5 })
  const queued = snapshot(5, [item("a")])
  for (const q of [queued, snapshot(4, [item("a")], { paused: true }),
    snapshot(4, [item("a")], { dispatchingId: "a" }), snapshot(4, [item("a")], { editingIds: ["a"] })]) {
    const view = queueForChat(q, [a], [])
    assert.deepEqual(view.waiting, ["a"])
    const updated = reconcileChatArrival(a, { ...view, previews: view.queue.previews })
    assert.equal(chatTimeline([], [], [updated], view.waiting, new Map()).rows.length, 0)
    const removed = queueForChat(snapshot(6, []), [updated], [])
    assert.equal(reconcileChatArrival(updated, { ...removed, previews: [] }), undefined)
  }
  const mixed = queueForChat(snapshot(6, [item("a"), item("other")], { submittingId: "a" }), [a], [])
  assert.deepEqual(mixed.waiting, ["other"])
  const oldDevice = snapshot(undefined, [item("a")])
  assert.deepEqual(queueForChat(oldDevice, [{ ...a, receiptSeq: null }], []).waiting, [])
  assert.deepEqual(queueForChat(oldDevice, [{ ...a, receiptSeq: null }], ["a"]).waiting, ["a"])
})

test("等高刷新不写滚动位置；贴底才跟随新内容，上翻几像素也不被拉回", () => {
  let top = 600, writes = 0
  const el = { scrollHeight: 1000, clientHeight: 400,
    get scrollTop() { return top }, set scrollTop(v) { writes++; top = v },
  }
  const pinned = atChatBottom(el)
  followChatBottom(el, pinned)
  assert.equal(writes, 0)
  el.scrollHeight += 80
  followChatBottom(el, pinned)
  followChatBottom(el, pinned)
  assert.equal(top, 680)
  assert.equal(writes, 1)
  top -= 8
  const reading = !atChatBottom(el)
  el.scrollHeight += 600
  el.clientHeight -= 22
  followChatBottom(el, !reading)
  assert.equal(top, 672)
  assert.equal(writes, 1)
})
