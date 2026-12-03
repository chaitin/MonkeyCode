import assert from "node:assert/strict"
import test from "node:test"
import {
  beginDeviceAuthorization,
  completeDeviceAuthorization,
  restoreDeviceGrant,
  saveDeviceGrant,
} from "../src/lib/workspace-oauth.ts"
import { directory, pendingInteractionNotice, refreshedRead, sendMessage } from "../src/lib/device-workspace.ts"

test("会话只有待处理摘要时提示去客户端处理，收到真实卡片或设备清除状态后不再提示", async () => {
  const reported = ["permission", "question", null, undefined, "unknown", false]
  const { sessions } = await directory({
    request: async (method) => method === "_monkeyai/projects/list" ? [] : {
      sessions: reported.map((pendingInteraction, i) => ({
        sessionId: String(i), _meta: { pendingInteraction },
      })),
    },
  })
  const kinds = sessions.map((s) => s.pendingInteraction)
  assert.deepEqual(kinds, ["permission", "question", undefined, undefined, undefined, undefined])
  assert.match(pendingInteractionNotice(kinds[0]), /未收到确认卡片/)
  assert.match(pendingInteractionNotice(kinds[1]), /未收到问题卡片/)
  assert.equal(pendingInteractionNotice(kinds[2]), undefined)
  for (const card of ["permission", "question"]) {
    for (const kind of kinds) assert.equal(pendingInteractionNotice(kind, card), undefined)
  }
})

test("授权只按实际授予的 scope 恢复；只读用户不会发出写请求", async (t) => {
  const origin = "http://localhost:5173",
    store = new Map()
  for (const [name, value] of Object.entries({
    location: { origin },
    sessionStorage: {
      setItem: (k, v) => store.set(k, v),
      getItem: (k) => store.get(k) ?? null,
      removeItem: (k) => store.delete(k),
    },
  })) {
    const prior = Object.getOwnPropertyDescriptor(globalThis, name)
    Object.defineProperty(globalThis, name, { configurable: true, value })
    t.after(() => {
      if (prior) Object.defineProperty(globalThis, name, prior)
      else delete globalThis[name]
    })
  }
  let scopes = "device:connect session:read"
  t.mock.method(globalThis, "fetch", async (url) =>
    Response.json(
      url === "/oauth/token"
        ? {
            token_type: "Bearer",
            access_token: "fixture",
            expires_in: 60,
            scope: scopes,
          }
        : { id: "u" }
    )
  )
  const target = {
    machineId: "00000000-0000-4000-8000-000000000001",
    name: "设备",
    sessionId: "s",
  }
  for (const [write, files, upload] of [
    [false, false, false],
    [false, false, true],
    [true, false, false],
    [true, true, false],
    [true, true, true],
  ]) {
    scopes =
      "device:connect session:read" +
      (write ? " session:control" : "") +
      (files ? " files:read" : "") +
      (upload ? " files:write" : "")
    const url = new URL(await beginDeviceAuthorization("u", target), origin)
    assert.equal(
      url.searchParams.get("scope"),
      "device:connect session:read session:control environment:read environment:manage files:read files:write"
    )
    const grant = await completeDeviceAuthorization(
      "u",
      new URLSearchParams({
        code: "fixture",
        state: url.searchParams.get("state"),
      })
    )
    assert.deepEqual(grant.target, target)
    saveDeviceGrant("u", grant)
    assert.equal(!!restoreDeviceGrant("u").canControlSessions, write)
    assert.equal(!!restoreDeviceGrant("u").canReadFiles, files)
    assert.equal(!!restoreDeviceGrant("u").canUploadFiles, write && upload)
  }
  await assert.rejects(
    sendMessage(
      { canWrite: false, request: () => assert.fail("只读授权不可发包") },
      "s",
      "test"
    ),
    /控制授权/
  )
})

test("切换会话或断开连接后忽略在途历史响应", async () => {
  let done
  const read = new Promise((resolve) => {
    done = resolve
  })
  const applied = []
  const refresh = refreshedRead(
    () => read,
    (v) => applied.push(v),
    (e) => assert.fail(String(e))
  )
  const pending = refresh.run()
  refresh.schedule()
  refresh.stop()
  done("旧会话")
  await pending
  assert.deepEqual(applied, [])
})
