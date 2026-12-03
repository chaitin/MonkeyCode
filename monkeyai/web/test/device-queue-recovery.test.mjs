import assert from "node:assert/strict"
import test from "node:test"
import {
  composerDrafts,
  draftKey,
} from "../src/pages/client/composer-drafts.ts"
import { queueReceipt, sendMessage } from "../src/lib/device-workspace.ts"
import {
  nextQueueMessage,
  pendingQueuePreviews,
  readDeviceQueue,
  readQueueRow,
} from "../src/pages/client/device-queue-row.ts"

const message = (id, extra = {}) => ({ id, text: "同一段文字", ...extra })
const snapshot = (messages, fields = {}) =>
  readDeviceQueue(
    { sessionId: "s", queue: { paused: false, messages, ...fields } },
    "s"
  )

test("恢复只受真正待确认的消息阻止，不把当前提交当作未确认", () => {
  const rows = [message("a"), message("b")]
  const submitting = { paused: true, dispatchingId: "a", submittingId: "a" }
  assert.equal(snapshot(rows, submitting).needsReview, false)
  assert.equal(
    snapshot(rows, { ...submitting, submittingId: undefined }).needsReview,
    true
  )
  assert.equal(
    snapshot(
      [rows[0], message("b", { steer: { state: "unconfirmed" } })],
      submitting
    ).needsReview,
    true
  )
  assert.equal(
    snapshot(rows, { paused: true, dispatchingId: "stale" }).needsReview,
    true
  )
})

test("已交付的插话和有历史编号的提交只在消息流预览，正式历史按编号接替", () => {
  const rows = [
    message("steer", { steer: { state: "pending" } }),
    message("send"),
    message("queued"),
  ]
  const q = snapshot(rows, {
    submittingId: "send",
    submittingMessageId: "history-2",
  })
  assert.deepEqual(
    q.messages.map((m) => m.id),
    ["queued"]
  )
  assert.deepEqual(
    pendingQueuePreviews(q.previews, []).map((m) => m.id),
    ["steer", "send"]
  )
  const history = [
    { id: "history-1", role: "user", queueMessageId: "steer" },
    { id: "history-2", role: "user" },
  ]
  assert.deepEqual(pendingQueuePreviews(q.previews, history), [])
  assert.deepEqual(
    pendingQueuePreviews(snapshot([rows[2]]).previews, history),
    []
  )
  assert.deepEqual(
    snapshot(rows, { submittingId: "steer" }).messages.map((m) => m.id),
    ["steer", "send", "queued"]
  )
})

test("连续回车跳过已交付的编号，不能绕过暂停、在途提交或待确认状态", () => {
  const rows = [message("a"), message("b"), message("c")]
  const handled = new Set(["a"])
  assert.equal(
    nextQueueMessage(snapshot(rows, { editingIds: ["b"] }), handled)?.id,
    "c"
  )
  for (const state of [
    { paused: true },
    { submittingId: "a" },
    { dispatchingId: "a" },
  ])
    assert.equal(nextQueueMessage(snapshot(rows, state), handled), undefined)
})

test("无正文的队列行保留引用、文件和独立画布节点，不重复显示同一来源", () => {
  const quote = {
    sessionId: "session",
    messageId: "q",
    role: "user",
    at: 1,
    text: "原文",
  }
  const fileRef = { sessionId: "session", path: "files/img.png" }
  const row = readQueueRow(
    {
      id: "m",
      text: "",
      quote,
      quotes: [quote],
      attachments: [
        { name: "图.png", path: fileRef.path, fileRef, canvasNodeId: "image" },
      ],
      canvasNodes: [
        { id: "image", title: "图" },
        { id: "web", title: "网页草稿" },
      ],
    },
    { dispatchingId: "m" }
  )
  assert.equal(row.actions, "recover")
  assert.deepEqual(
    row.parts.map((p) => p.kind),
    ["quote", "file", "canvas"]
  )
  assert.deepEqual(row.parts[0].source, quote)
  assert.deepEqual(row.parts[1].file.fileRef, fileRef)
  assert.equal(row.parts[2].title, "网页草稿")
})

test("带附件、引用或画布节点的条目只在结果待确认时开放手动处理", () => {
  const queue = { paused: true }
  for (const content of [
    { attachments: [{ name: "说明.txt" }] },
    { quotes: [{ text: "引用" }] },
    { quote: { text: "旧格式引用" } },
    { canvasNodes: [{ id: "node" }] },
  ]) {
    const message = { id: "original", text: "", ...content }
    assert.equal(readQueueRow(message, queue).actions, "hidden")
    const dispatch = { ...queue, dispatchingId: message.id }
    const row = readQueueRow(message, dispatch)
    assert.equal(row.id, message.id)
    assert.equal(row.actions, "recover")
    assert.equal(
      readQueueRow({ ...message, steer: { state: "unconfirmed" } }, queue)
        .actions,
      "recover"
    )
    assert.equal(
      readQueueRow(message, { ...dispatch, submittingId: message.id }).actions,
      "hidden"
    )
    assert.equal(
      readQueueRow(message, { ...dispatch, editingIds: [message.id] }).actions,
      "hidden"
    )
    assert.equal(
      readQueueRow({ ...message, steer: { state: "pending" } }, queue).actions,
      "hidden"
    )
  }
})

test("普通文本保留正常操作，提交期间不能按待确认消息重发", () => {
  const message = { id: "text", text: "下一条", attachments: [], quotes: [] }
  assert.equal(
    readQueueRow(message, { dispatchingId: "other" }).actions,
    "ready"
  )
  assert.equal(
    readQueueRow(message, { dispatchingId: "text", submittingId: "text" })
      .actions,
    "locked"
  )
  assert.equal(
    readQueueRow(message, { dispatchingId: "text" }).actions,
    "recover"
  )
})

test("设备入队后断线，刷新页面用原编号查询，不再次入队", async (t) => {
  const values = new Map()
  const original = Object.getOwnPropertyDescriptor(globalThis, "localStorage")
  Object.defineProperty(globalThis, "localStorage", {
    configurable: true,
    value: {
      setItem: (k, v) => values.set(k, v),
      getItem: (k) => values.get(k) ?? null,
    },
  })
  t.after(() =>
    original
      ? Object.defineProperty(globalThis, "localStorage", original)
      : delete globalThis.localStorage
  )
  const key = draftKey("user", "device", "session", "")
  const id = crypto.randomUUID(),
    calls = []
  const channel = {
    canWrite: true,
    async request(method, params) {
      calls.push(method)
      if (method === "_monkeyai/session/queue") {
        assert.equal(params.id, id)
        assert.equal(params._meta.operationId, id)
        throw new Error("回执丢失")
      }
      assert.equal(params.operationId, id)
      return {
        version: 1,
        method: "_monkeyai/session/queue",
        state: "completed",
        operationId: id,
        target: { userId: "user", machineId: "device" },
        sessionId: "session",
        clientMessageId: id,
        result: { sessionId: "session", clientMessageId: id, action: "add" },
      }
    },
  }
  const drafts = composerDrafts()
  drafts.begin(key, "任务", [], [], id)
  await assert.rejects(
    sendMessage(channel, "session", "任务", [], [], id),
    /回执丢失/
  )
  drafts.settle(key, false)
  const saved = composerDrafts().read(key)
  assert.equal(saved.pending, "任务")
  assert.equal(saved.text, "")
  assert.equal(
    await queueReceipt(
      channel,
      "session",
      saved.pendingOperation,
      "user",
      "device"
    ),
    "completed"
  )
  assert.deepEqual(calls, [
    "_monkeyai/session/queue",
    "_monkeyai/operations/get",
  ])
})
