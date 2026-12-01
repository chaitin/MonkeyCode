import assert from "node:assert/strict"
import test from "node:test"
import {
  composerDrafts,
  draftKey,
} from "../src/pages/client/composer-drafts.ts"
import { queueReceipt, sendMessage } from "../src/lib/device-workspace.ts"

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
