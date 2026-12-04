import assert from "node:assert/strict"
import test from "node:test"
import { setImmediate as settle } from "node:timers/promises"
import { createDeviceInteractions } from "../src/lib/device-interactions.ts"

const direct = "session/request_permission",
  reference = "_monkeyai/session/interaction/request"
const answer = "_monkeyai/session/interaction/answer"
const ref = {
  kind: "permission",
  sessionId: "s",
  requestId: "request",
  interactionVersion: crypto.randomUUID(),
  deliveryId: crypto.randomUUID(),
}
const params = {
  sessionId: "s",
  toolCall: {
    toolCallId: "call",
    name: "Read",
    rawInput: { file_path: "notes.txt" },
  },
  options: [
    { optionId: "once:1", kind: "allow_once", name: "允许一次" },
    { optionId: "trust:2", kind: "allow_always", name: "总是允许" },
    { optionId: "no:3", kind: "reject_once", name: "拒绝" },
  ],
}
const versioned = {
  ...params,
  _meta: {
    requestId: ref.requestId,
    interactionVersion: ref.interactionVersion,
    answerMethod: answer,
  },
}
const body = { ...ref, params: versioned }
const released = {
  outcome: { outcome: "cancelled" },
  _meta: { abandoned: true },
}
const selected = (optionId) => ({ outcome: { outcome: "selected", optionId } })
function setup(io = {}) {
  const replies = []
  const box = createDeviceInteractions({
    read: assert.fail,
    request: assert.fail,
    reply: (...args) => replies.push(args),
    ...io,
  })
  return { box, replies }
}

test("审批和提问按投递顺序展示；只用用户点选的原始 optionId 回包", async () => {
  for (const id of ["once:1", "no:3"]) {
    const { box, replies } = setup()
    box.receive(1, "_monkeyai/session/question", {
      sessionId: "s",
      requestId: "q",
      questions: [{ header: "主题", question: "请说明", options: [] }],
    })
    assert.equal(box.receive(2, direct, params), true)
    assert.equal(box.current("s").kind, "question")
    await box.current("s").answer({ cancelled: true })
    const approval = box.current("s")
    assert.equal(approval.kind, "permission")
    assert.equal(approval.permission.toolCall.name, "Read")
    await assert.rejects(approval.select("made-up"))
    await assert.rejects(approval.select("trust:2"))
    assert.deepEqual(replies, [[1, { cancelled: true }]])
    await approval.select(id)
    assert.deepEqual(replies[1], [2, selected(id)])
    await assert.rejects(approval.select(id))
    assert.equal(replies.length, 2)
    assert.equal(box.current("s"), undefined)
  }
})

test("引用正文身份不符时不能审批；重试和回执与同一次决策绑定", async () => {
  let read = 0
  const calls = [],
    receipt = Promise.withResolvers()
  const { box, replies } = setup({
    read: async (r) => {
      assert.deepEqual(r, ref)
      return ++read === 1 ? { ...body, deliveryId: crypto.randomUUID() } : body
    },
    request: async (m, p) => {
      assert.equal(m, answer)
      calls.push(p)
      if (calls.length === 1)
        return { ...ref, state: "resolved", answerId: "wrong" }
      return receipt.promise
    },
  })
  box.receive("rpc", reference, ref)
  box.current("s").load()
  await settle()
  assert.ok(box.current("s").error)
  await assert.rejects(box.current("s").select("once:1"))
  box.current("s").load()
  await settle()
  const approval = box.current("s")
  assert.equal(approval.permission.toolCall.toolCallId, "call")
  await assert.rejects(approval.select("no:3"), /未确认/)
  await assert.rejects(approval.select("once:1"), /重试原回答/)
  const retry = approval.select("no:3")
  await approval.select("no:3")
  assert.deepEqual(calls[0], calls[1])
  assert.equal(calls.length, 2)
  assert.deepEqual(calls[0].response, selected("no:3"))
  assert.equal(calls[0].requestId, "request")
  assert.equal(calls[0].answerId, calls[0]._meta.operationId)
  assert.deepEqual(replies, [])
  assert.equal(box.current("s"), approval)
  receipt.resolve({ ...ref, state: "resolved", answerId: calls[0].answerId })
  await retry
  assert.deepEqual(replies, [["rpc", released]])
  assert.equal(box.current("s"), undefined)
})

test("撤回、断线和其他端先处理不会误授权，迟到正文不能恢复旧卡", async () => {
  for (const disconnect of [true, false]) {
    const bodyRead = Promise.withResolvers()
    let signal
    const { box, replies } = setup({
      read: (_r, s) => {
        signal = s
        return bodyRead.promise
      },
    })
    box.receive(1, reference, ref)
    box.current("s").load()
    box.cancel({ ...ref, sessionId: "other" })
    assert.equal(signal.aborted, false)
    if (disconnect) box.clear()
    else box.cancel(ref)
    bodyRead.resolve(body)
    await settle()
    assert.equal(signal.aborted, true)
    assert.equal(box.current("s"), undefined)
    assert.deepEqual(replies, disconnect ? [] : [[1, released]])
    if (!disconnect) {
      box.receive(2, reference, ref)
      assert.equal(box.current("s"), undefined)
      assert.deepEqual(replies[1], [2, released])
    }
  }
  const { box, replies } = setup({
    request: async () => {
      throw new Error("already_resolved")
    },
  })
  box.receive(4, direct, versioned)
  await box.current("s").select("once:1")
  assert.equal(box.current("s"), undefined)
  assert.deepEqual(replies, [[4, released]])
  box.receive(5, direct, params)
  box.cancel({ sessionId: "s", requestId: "request", toolCallId: "call" })
  assert.deepEqual(replies[1], [5, released])
  assert.equal(box.current("s"), undefined)
})

test("未知或歧义审批格式不入队、不回传授权", () => {
  const { box, replies } = setup()
  for (const bad of [
    { options: [{ ...params.options[0], kind: "unknown" }] },
    { options: [params.options[0], params.options[0]] },
    { toolCall: {} },
    { _meta: { answerMethod: answer } },
  ]) {
    assert.equal(box.receive(1, direct, { ...params, ...bad }), false)
  }
  assert.equal(box.current("s"), undefined)
  assert.deepEqual(replies, [])
})
