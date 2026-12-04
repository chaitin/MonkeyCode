import assert from "node:assert/strict"
import test from "node:test"
import {
  applySidebarAction,
  createDeviceFolder,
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

test("目录导航沿用设备返回的根、上一级和当前路径；刷新重新读取当前目录", async () => {
  const paths = []
  const roots = [
    { name: "u", path: "/home/u", home: true },
    { name: "/", path: "/" },
  ]
  const ch = {
    canBrowseFolders: true,
    request: async (method, params) => {
      assert.equal(method, "_monkeyai/directories/list")
      paths.push(params.path)
      const path = params.path ?? "/home/u"
      return {
        target: { userId: "u", machineId: "m" },
        path,
        parent: path === "/" ? null : "/home",
        roots,
        entries: [],
        nextOffset: null,
        revision: "r",
      }
    },
  }
  const read = (path) => readSidebarFolder(ch, "u", "m", path)
  const home = await read("")
  assert.equal(home.roots.filter((root) => !root.home).length, 1)
  const root = await read(home.roots.find((root) => !root.home).path)
  assert.equal(root.parent, null)
  const parent = await read(home.parent)
  await read(parent.path)
  assert.deepEqual(paths, [undefined, "/", "/home", "/home"])
})

test("新建文件夹只写一次并返回设备确认的路径；拒绝无权限、非法名称和异设备回执", async () => {
  const requests = []
  const target = { userId: "u", machineId: "m" }
  const ch = {
    canCreateFolders: false,
    request: async (method, params) => {
      requests.push([method, params])
      return { target, path: "/work/验收" }
    },
  }
  const create = (name) => createDeviceFolder(ch, "u", "m", "/work", name)
  await assert.rejects(create("验收"), /授权/)
  ch.canCreateFolders = true
  for (const name of ["", "..", "a/b", "a\\b"])
    await assert.rejects(create(name), /单个/)
  assert.equal(requests.length, 0)
  assert.equal(await create("验收"), "/work/验收")
  assert.deepEqual(requests, [
    ["_monkeyai/directories/create", { path: "/work", name: "验收" }],
  ])
  target.machineId = "other"
  await assert.rejects(create("验收"), /未确认/)
  ch.request = async () => {
    throw new Error("directory_exists")
  }
  await assert.rejects(create("验收"), /directory_exists/)
})
