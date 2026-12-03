import assert from "node:assert/strict"
import test from "node:test"
import {
  createDeviceProject,
  createSession,
} from "../src/lib/device-workspace.ts"
import {
  composerDrafts,
  draftKey,
} from "../src/pages/client/composer-drafts.ts"

const project = {
  id: "p",
  name: "项目甲",
  cwd: "/device/project",
  missing: false,
}

test("创建项目只登记目录，首发才用返回的项目标识和目录新建会话", async () => {
  const calls = []
  const channel = {
    canWrite: true,
    request: async (method, params) => {
      calls.push([method, params])
      return method === "_monkeyai/projects/create"
        ? project
        : { sessionId: "s" }
    },
  }
  const result = await createDeviceProject(channel, project.name, project.cwd)
  assert.deepEqual(calls, [
    ["_monkeyai/projects/create", { name: project.name, cwd: project.cwd }],
  ])
  assert.equal(await createSession(channel, result), "s")
  assert.equal(calls[1][0], "session/new")
  assert.equal(calls[1][1].cwd, project.cwd)
  assert.equal(calls[1][1]._meta.projectId, project.id)
})

test("独立文件夹和默认工作区不会带上项目标识", async () => {
  for (const cwd of ["/device/other", ""]) {
    const channel = {
      canWrite: true,
      request: async (method, params) => {
        assert.equal(method, "session/new")
        assert.equal(params.cwd, cwd)
        assert.ok(!("projectId" in params._meta))
        return { sessionId: "s" }
      },
    }
    await createSession(channel, undefined, undefined, undefined, cwd)
  }
})

test("项目不可用、只读或设备未确认时不继续创建会话", async () => {
  const ch = { canWrite: false, request: () => assert.fail("不应写入设备") }
  await assert.rejects(createDeviceProject(ch, "甲", "/a"), /只读/)
  await assert.rejects(
    createSession({ ...ch, canWrite: true }, { ...project, missing: true }),
    /不可用/
  )
  await assert.rejects(
    createDeviceProject(
      { canWrite: true, request: async () => ({}) },
      "甲",
      "/a"
    ),
    /信息不完整/
  )
})

test("侧栏重进指定项目时覆盖旧选择，但保留原稿和附件", () => {
  const drafts = composerDrafts()
  const key = draftKey("user", "device", "", project.id)
  const other = draftKey("user", "device", "", "other")
  const files = [{ id: "f", name: "说明.txt", size: 1 }]
  drafts.update(key, { text: "待发送", files, destination: "other" })
  drafts.update(other, { text: "另一份稿", destination: "", folder: "/other" })
  drafts.openProject(key)
  assert.equal(drafts.read(key).destination ?? project.id, project.id)
  assert.equal(drafts.read(key).text, "待发送")
  assert.deepEqual(drafts.read(key).files, files)
  assert.equal(drafts.read(other).folder, "/other")
  drafts.openProject(other)
  assert.equal(drafts.read(other).folder, undefined)
  assert.equal(drafts.read(other).text, "另一份稿")
})
