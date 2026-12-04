import assert from "node:assert/strict"
import test from "node:test"
import { setImmediate as settle } from "node:timers/promises"
import { createDeviceInteractions } from "../src/lib/device-interactions.ts"

const direct = "_monkeyai/session/question"
const reference = "_monkeyai/session/interaction/request"
const answer = "_monkeyai/session/interaction/answer"
const ref = {
  kind: "question",
  sessionId: "s1",
  requestId: "q1",
  interactionVersion: crypto.randomUUID(),
  deliveryId: crypto.randomUUID(),
}
const question = {
  header: "颜色",
  question: "选什么颜色？",
  multiSelect: false,
  options: [{ label: "蓝色", description: "海洋色" }],
}
const params = {
  sessionId: ref.sessionId,
  requestId: ref.requestId,
  questions: [question],
}
const body = {
  ...ref,
  params: {
    ...params,
    _meta: {
      requestId: ref.requestId,
      interactionVersion: ref.interactionVersion,
      answerMethod: answer,
    },
  },
}
const response = {
  answers: [
    {
      header: question.header,
      question: question.question,
      selected: ["蓝色"],
    },
  ],
}
const abandoned = { _meta: { abandoned: true } }
function inbox(io = {}) {
  const replies = []
  return {
    replies,
    box: createDeviceInteractions({
      request: assert.fail,
      read: assert.fail,
      reply: (id, result) => replies.push([id, result]),
      ...io,
    }),
  }
}

test("重连后订阅回执能单独恢复等待状态，在途列表不能覆盖它", async () => {
  const ack = Promise.withResolvers()
  const { box, replies } = inbox({ request: () => ack.promise })
  const started = box.revision
  const watching = box.watchSession("s1", new AbortController().signal)
  box.applyList([{ id: "s1" }], started)
  ack.resolve({ sessionId: "s1", pendingInteraction: "question" })
  await watching
  box.applyList([{ id: "s1" }], started)
  assert.equal(box.reported("s1"), "question")
  assert.equal(box.current("s1"), undefined)
  assert.deepEqual(replies, [])
})

test("回答或撤回后，较早的列表和订阅回执都不能重新显示等待提示", async () => {
  for (const cancel of [false, true]) {
    const ack = Promise.withResolvers()
    const { box } = inbox({ request: () => ack.promise })
    const rows = [{ id: "s1", pendingInteraction: "question" }]
    box.applyList(rows, box.revision)
    const started = box.revision
    const watching = box.watchSession("s1", new AbortController().signal)
    box.receive(1, direct, params)
    if (cancel) box.cancel(params)
    else await box.current("s1").answer(response)
    box.applyList(rows, started)
    ack.resolve({ sessionId: "s1", pendingInteraction: "question" })
    await watching
    assert.equal(box.current("s1"), undefined)
    assert.equal(box.reported("s1"), undefined)
    box.applyList(rows, box.revision)
    assert.equal(box.reported("s1"), "question", "不能屏蔽同一会话的下一个问题")
  }
})

test("只读会话收到显式清除后立刻收起提示，不清其他会话或发送 RPC", () => {
  const { box, replies } = inbox()
  const rows = ["s1", "s2"].map(id => ({ id, pendingInteraction: "permission" }))
  box.applyList(rows, box.revision)
  const started = box.revision
  box.observeState({ sessionId: "s1", state: { status: "running" } })
  assert.equal(box.reported("s1"), "permission")
  box.observeState({ sessionId: "s1", state: { pendingInteraction: null } })
  box.applyList(rows, started)
  assert.equal(box.reported("s1"), undefined)
  assert.equal(box.reported("s2"), "permission")
  assert.deepEqual(replies, [])
})

test("直接投递按会话排队；真实选择和稍后回答用原 RPC ID 返回，不代答审批", async () => {
  const { box, replies } = inbox()
  assert.equal(box.receive(1, "session/request_permission", params), false)
  assert.equal(box.receive(2, reference, { ...ref, kind: "unknown" }), false)
  assert.equal(box.receive(3, direct, { ...params, questions: [] }), false)
  box.receive("first", direct, params)
  box.receive(5, direct, { ...params, requestId: "q2" })
  box.receive(6, direct, { ...params, sessionId: "s2" })
  const first = box.current("s1")
  assert.deepEqual(first.questions, [question])
  assert.notEqual(box.current("s2"), first)
  assert.deepEqual(replies, [])
  await first.answer(response)
  await assert.rejects(first.answer(response))
  await box.current("s1").answer({ cancelled: true })
  assert.deepEqual(replies, [
    ["first", response],
    [5, { cancelled: true }],
  ])
  assert.equal(box.current("s1"), undefined)
  assert.ok(box.current("s2"))
})

test("远程引用只读取匹配投递；设备确认前保留卡片，重试沿用同一答案标识", async () => {
  const calls = []
  let reads = 0
  const { box, replies } = inbox({
    async read(r) {
      assert.deepEqual(r, ref)
      return ++reads === 1 ? { ...body, deliveryId: crypto.randomUUID() } : body
    },
    async request(method, p) {
      assert.equal(method, answer)
      calls.push(p)
      if (calls.length === 1) throw new Error("设备响应超时")
      return { ...ref, answerId: p.answerId, state: "resolved" }
    },
  })
  assert.equal(box.receive("rpc", reference, ref), true)
  box.current("s1").load()
  await settle()
  assert.ok(box.current("s1").error)
  assert.equal(box.current("s1").questions, undefined)
  box.current("s1").load()
  await settle()
  assert.deepEqual(box.current("s1").questions, [question])
  await assert.rejects(box.current("s1").answer(response), /超时/)
  await assert.rejects(
    box.current("s1").answer({ cancelled: true }),
    /重试原回答/
  )
  assert.deepEqual(replies, [])
  await box.current("s1").answer(response)
  assert.equal(calls.length, 2)
  assert.deepEqual(calls[0], calls[1])
  assert.deepEqual(calls[0].response, response)
  assert.equal(calls[0]._meta.operationId, calls[0].answerId)
  assert.deepEqual(replies, [["rpc", abandoned]])
  assert.equal(box.current("s1"), undefined)
})

test("撤回或断线取消正文读取；迟到结果不能让已失效的问题重新出现", async () => {
  for (const disconnect of [false, true]) {
    const read = Promise.withResolvers()
    let signal
    const { box, replies } = inbox({
      read: (_, s) => {
        signal = s
        return read.promise
      },
    })
    box.receive(3, reference, ref)
    box.current("s1").load()
    box.cancel({ ...ref, interactionVersion: crypto.randomUUID() })
    assert.ok(box.current("s1"))
    if (disconnect) box.clear()
    else box.cancel(ref)
    assert.equal(signal.aborted, true)
    read.resolve(body)
    await settle()
    assert.equal(box.current("s1"), undefined)
    assert.deepEqual(replies, disconnect ? [] : [[3, abandoned]])
  }
})

test("另一端先回答不重复提交；旧回执不能收起下一张卡片", async () => {
  const sent = Promise.withResolvers()
  let calls = 0
  const { box, replies } = inbox({
    request() {
      calls++
      return sent.promise
    },
  })
  box.receive(1, direct, body.params)
  box.receive(2, direct, { ...params, requestId: "q2" })
  const first = box.current("s1")
  const submitting = first.answer(response)
  await first.answer(response)
  assert.equal(calls, 1)
  box.cancel(ref)
  const second = box.current("s1")
  assert.notEqual(second, first)
  sent.resolve({})
  await submitting
  assert.equal(box.current("s1"), second)
  assert.deepEqual(replies, [[1, abandoned]])
})
