import assert from "node:assert/strict"
import test from "node:test"
import {
  environments,
  workspaceDeviceList,
} from "../src/lib/workspace-cloud.ts"

const env = {
  id: "a",
  name: "我的云电脑",
  machine_id: null,
  phase: "pending",
  desired: "running",
  generation: 1,
  observed_generation: 0,
  connectable: false,
  spec: { runtime_package: { architecture: "arm64" } },
}
const endpoint = {
  machine_id: "m",
  display_name: env.name,
  platform: "linux",
  arch: "arm64",
  status: "online",
}

test("申请、绑定设备和就绪始终使用同一张卡片和同一套计数", () => {
  const pending = workspaceDeviceList([], [env])
  assert.equal(pending.summary, "共 1 台设备 · 1 台申请中")
  assert.equal(pending.rows[0].arch, "arm64")
  const bound = { ...env, machine_id: "m", phase: "starting" }
  const binding = workspaceDeviceList([endpoint], [bound])
  assert.equal(binding.summary, pending.summary)
  assert.deepEqual(binding.rows, [{ ...pending.rows[0], machine_id: "m" }])
  const ready = workspaceDeviceList(
    [endpoint],
    [{ ...bound, phase: "running", connectable: true }]
  )
  assert.equal(ready.summary, "共 1 台设备 · 1 台在线")
  assert.equal(ready.rows[0].key, pending.rows[0].key)
  assert.equal(
    workspaceDeviceList([{ ...endpoint, machine_id: "other" }], [bound])
      .summary,
    "共 2 台设备 · 1 台在线 · 1 台申请中"
  )
})

test("只有已确认的创建失败才移除设备；查询失败、运行异常及已停止均保留", async (t) => {
  let status = "succeeded",
    unavailable = false,
    reads = 0
  let snapshot = {
    ...env,
    phase: "failed",
    observed_generation: 1,
    machine_id: "m",
  }
  t.mock.method(globalThis, "fetch", async (url, init) => {
    assert.equal(init.method, undefined)
    if (!url.includes("/operations?"))
      return Response.json({ items: [snapshot], page: 1 })
    reads++
    return unavailable
      ? new Response(null, { status: 503 })
      : Response.json({
          items: [
            {
              id: "op",
              kind: "create",
              generation: 1,
              desired: "running",
              status,
            },
          ],
          page: 1,
        })
  })
  const known = new Set()
  const read = async () =>
    workspaceDeviceList(
      [endpoint],
      await environments("fixture", new AbortController().signal, known)
    )
  assert.equal((await read()).rows[0].status, "failed")
  unavailable = true
  assert.equal((await read()).rows.length, 1)
  unavailable = false
  status = "failed"
  assert.equal((await read()).rows.length, 0)
  const count = reads
  assert.equal((await read()).summary, "共 0 台设备 · 0 台在线")
  assert.equal(reads, count)
  snapshot = {
    ...snapshot,
    generation: 2,
    desired: "stopped",
    phase: "stopped",
  }
  assert.equal((await read()).rows[0].status, "stopped")
})
