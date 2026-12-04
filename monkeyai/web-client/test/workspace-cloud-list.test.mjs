import assert from "node:assert/strict"
import test from "node:test"
import {
  changeEnvironmentPower,
  cloudMenuItems,
  cloudOperations,
  cloudRuntime,
  environments,
  environmentState,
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
  remote_access_state: "enabled",
  execution_supported: true,
  protocols: { acp: [1], runtime_api: [1] },
}

test("云电脑菜单按确认状态决定显示项，只读或忙碌时只禁用变更项", () => {
  const all = ["details", "runtime", "stop", "delete"]
  const cases = [
    ["running", "running", 2, all], ["running", "starting", 1, all],
    ["stopped", "running", 1, all, ["stop"]], ["stopped", "stopped", 1, all, ["stop"]],
    ["stopped", "stopped", 2, ["details", "runtime", "delete"]],
    ["stopped", "failed", 2, all], ["deleted", "running", 1, ["details"]],
    ["deleted", "failed", 1, ["details"]], ["deleted", "failed", 2, ["details", "delete"]],
    ["deleted", "deleted", 2, []],
  ]
  for (const [desired, phase, observed_generation, visible, blocked = []] of cases) {
    const device = { ...env, desired, phase, observed_generation, generation: 2 }
    for (const canChange of [true, false]) {
      const menu = cloudMenuItems(device, canChange)
      assert.deepEqual(menu.map(item => item.action), visible)
      assert.deepEqual(menu.filter(item => item.disabled).map(item => item.action), canChange ? blocked : visible.filter(key => key === "stop" || key === "delete"))
    }
  }
})

test("启停请求以账号授权和确认时的代次提交，受理回执不等于宿主已完成", async t => {
  const running = { ...env, phase: "running", observed_generation: 1 }
  const stopped = { ...env, phase: "stopped", desired: "stopped", generation: 2, observed_generation: 2 }
  const calls = []
  t.mock.method(globalThis, "fetch", async (path, init) => {
    const body = JSON.parse(init.body)
    calls.push({ path, ...body })
    assert.equal(init.method, "POST")
    assert.equal(init.headers.Authorization, "Bearer device-grant")
    assert.equal(init.credentials, "omit")
    const starting = path.endsWith("/start")
    const desired = starting ? "running" : "stopped"
    return Response.json({ environment: { ...(starting ? stopped : running), desired, generation: body.generation + 1 },
      operation: { id: "op", environment_id: env.id, desired } }, { status: 202 })
  })
  const stopping = await changeEnvironmentPower("device-grant", running, "stop")
  assert.equal(environmentState(stopping), "stopping")
  await assert.rejects(changeEnvironmentPower("device-grant", stopping, "start"))
  await assert.rejects(changeEnvironmentPower("device-grant", stopping, "stop"))
  await assert.rejects(changeEnvironmentPower("device-grant", { ...stopped, desired: "deleted" }, "start"))
  const starting = await changeEnvironmentPower("device-grant", stopped, "start")
  assert.equal(environmentState(starting), "starting")
  assert.deepEqual(calls.map(({ path, generation }) => [path, generation]), [["/api/v1/environments/a/stop", 1], ["/api/v1/environments/a/start", 2]])
  assert.notEqual(calls[0].request_key, calls[1].request_key)
})

test("回执丢失后按同键重试，状态冲突或回执不匹配不会被当作成功", async t => {
  const stopped = { ...env, phase: "stopped", desired: "stopped", observed_generation: 1 }
  const bodies = []
  t.mock.method(globalThis, "fetch", async (_path, init) => {
    bodies.push(init.body)
    if (bodies.length === 1) throw new TypeError("offline")
    if (bodies.length === 2) return Response.json({ error: { code: "generation_conflict" } }, { status: 409 })
    return Response.json({ environment: stopped, operation: { id: "op", environment_id: "another-device", desired: "running" } })
  })
  await assert.rejects(changeEnvironmentPower("token", stopped, "start"), TypeError)
  await assert.rejects(changeEnvironmentPower("token", stopped, "start"), { code: "generation_conflict" })
  assert.equal(bodies[0], bodies[1])
  assert.ok(JSON.parse(bodies[0]).request_key)
  await assert.rejects(changeEnvironmentPower("token", stopped, "start"), /回执/)
})

test("打开操作记录和版本信息只读取所选实例，不提交变更", async t => {
  const paths = []
  t.mock.method(globalThis, "fetch", async (path, init) => {
    assert.equal(init.method ?? "GET", "GET")
    assert.equal(init.body, undefined)
    assert.equal(init.headers.Authorization, "Bearer fixture")
    paths.push(path)
    return Response.json(path.endsWith("/runtime") ? { current_version: "1", latest_version: "2", update_available: true, can_update: false } : { page: 2, items: [] })
  })
  const signal = new AbortController().signal
  assert.deepEqual(await cloudOperations("fixture", "env-a", 2, signal), [])
  assert.equal((await cloudRuntime("fixture", "env-a", signal)).latest_version, "2")
  assert.deepEqual(paths, ["/api/v1/environments/env-a/operations?page=2&page_size=20", "/api/v1/environments/env-a/runtime"])
})

test("申请、绑定设备和就绪始终使用同一张卡片和同一套计数", () => {
  const pending = workspaceDeviceList([], [env])
  assert.equal(pending.applying, 1)
  assert.equal(pending.rows[0].arch, "arm64")
  const bound = { ...env, machine_id: "m", phase: "starting" }
  const binding = workspaceDeviceList([endpoint], [bound])
  assert.equal(binding.applying, pending.applying)
  assert.deepEqual(binding.rows, [{ ...pending.rows[0], machine_id: "m" }])
  const ready = workspaceDeviceList(
    [endpoint],
    [{ ...bound, phase: "running", observed_generation: 1, connectable: true }]
  )
  assert.equal(ready.applying, 0)
  assert.equal(ready.rows[0].key, pending.rows[0].key)
  const mixed = workspaceDeviceList([{ ...endpoint, machine_id: "other" }], [bound])
  assert.equal(mixed.rows.length, 2)
  assert.equal(mixed.applying, 1)
})

test("只有确认停止的云电脑有启动入口，过期回报和物理设备不会误获入口", () => {
  const stopped = { ...env, phase: "stopped", desired: "stopped", generation: 2, observed_generation: 2 }
  for (const [fields, expected, startable] of [
    [{}, "stopped", true],
    [{ phase: "running", observed_generation: 1, connectable: true }, "stopping", false],
    [{ desired: "running", observed_generation: 1 }, "starting", false],
    [{ desired: "deleted", observed_generation: 1 }, "deleting", false],
    [{ phase: "failed" }, "failed", false],
    [{ desired: "deleted", phase: "deleted" }, undefined, false],
  ]) {
    for (const machine_id of [null, endpoint.machine_id]) {
      const cloud = { ...stopped, ...fields, machine_id }
      const { rows } = workspaceDeviceList(machine_id ? [endpoint] : [], [cloud])
      assert.equal(rows[0]?.status, expected)
      assert.equal(rows[0]?.startTarget ?? null, startable ? cloud : null)
    }
  }
  for (const [fields, expected] of [
    [{}, "online"], [{ status: "offline" }, "offline"], [{ status: "updating" }, "updating"],
    [{ remote_access_state: "disabled" }, "disabled"], [{ remote_access_state: "revoked" }, "revoked"],
    [{ execution_supported: false }, "unsupported"], [{ protocols: { acp: [2], runtime_api: [1] } }, "incompatible"],
  ]) {
    const [row] = workspaceDeviceList([{ ...endpoint, ...fields }], []).rows
    assert.equal(row.status, expected)
    assert.equal(row.startTarget, null)
  }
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
  assert.equal((await read()).applying, 0)
  assert.equal(reads, count)
  snapshot = {
    ...snapshot,
    generation: 2,
    desired: "stopped",
    phase: "stopped",
    observed_generation: 2,
  }
  assert.equal((await read()).rows[0].status, "stopped")
})
