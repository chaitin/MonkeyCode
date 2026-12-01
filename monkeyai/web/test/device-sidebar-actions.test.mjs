import assert from "node:assert/strict"
import test from "node:test"
import {
  applySidebarAction,
  readSidebarFolder,
} from "../src/lib/device-sidebar-actions.ts"

test("批量整理逐项报告结果，可以只重试失败的会话", async () => {
  const sent = []
  const ch = {
    canWrite: true,
    async request(method, params) {
      assert.equal(method, "_monkeyai/session/flags")
      sent.push(params.sessionId)
      if (params.sessionId === "B" && sent.length === 2)
        throw new Error("设备忙")
    },
  }
  const op = {
    kind: "flag",
    ids: ["A", "B", "C"],
    field: "archived",
    value: true,
  }
  const result = await applySidebarAction(ch, op)
  assert.deepEqual(result, {
    succeeded: ["A", "C"],
    failures: [{ id: "B", reason: "设备忙" }],
  })
  assert.deepEqual(
    await applySidebarAction(ch, {
      ...op,
      ids: result.failures.map((f) => f.id),
    }),
    { succeeded: ["B"], failures: [] }
  )
  assert.deepEqual(sent, ["A", "B", "C", "B"])
})

test("缺少目录能力不发请求；返回主目录不沿用旧路径", async () => {
  const requests = []
  const ch = {
    canWrite: true,
    canBrowseFolders: false,
    async request(method, params) {
      assert.equal(method, "_monkeyai/directories/list")
      requests.push(params)
      if (params.path) throw new Error("目录不存在")
      return {
        target: { userId: "u", machineId: "m" },
        path: "/home/u",
        parent: "/home",
        entries: [],
        nextOffset: null,
        revision: "r",
      }
    },
  }
  await assert.rejects(readSidebarFolder(ch, "u", "m", "/old"), /不支持/)
  assert.deepEqual(requests, [])
  ch.canBrowseFolders = true
  await assert.rejects(readSidebarFolder(ch, "u", "m", "/old"), /目录不存在/)
  assert.equal((await readSidebarFolder(ch, "u", "m", "")).path, "/home/u")
  assert.deepEqual(requests, [{ path: "/old" }, {}])
})
