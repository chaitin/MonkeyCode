import assert from "node:assert/strict"
import test from "node:test"
import { newModelSelection } from "../src/lib/device-models.ts"
import { createSession } from "../src/lib/device-workspace.ts"

const model = (
  id,
  kind = "text",
  levels = ["off", "low", "medium", "high"],
  ready = true
) => ({ id, kind, levels, ready })
const catalog = [
  model("image", "image"),
  model("unavailable", "text", [], false),
  model("z"),
  model("a", "text", ["on"]),
]

test("新建会话首选目录中可用的对话模型，创建参数不夹带媒体回显", async () => {
  const selection = newModelSelection(catalog, {})
  assert.deepEqual(selection, {
    model: "z",
    thinking: { enabled: true, effort: "medium" },
  })
  await createSession(
    {
      canWrite: true,
      request: async (method, { _meta: { operationId, ...meta } }) => {
        assert.equal(method, "session/new")
        assert.ok(operationId)
        assert.deepEqual(meta, {
          ...selection,
          mode: "auto",
          profile: "specialist",
        })
        return { sessionId: "new" }
      },
    },
    undefined,
    { mode: "auto", expertId: "specialist" },
    selection
  )
})

test("切换模型仅取本模型的草稿档位，保留显式媒体选择", () => {
  const draft = {
    model: "z",
    depths: { z: { enabled: true, effort: "high" } },
    mediaModels: { image: "image" },
  }
  assert.equal(newModelSelection(catalog, draft).thinking.effort, "high")
  assert.deepEqual(newModelSelection(catalog, { ...draft, model: "a" }), {
    model: "a",
    thinking: { enabled: true },
    mediaModels: { image: "image" },
  })
  assert.equal(newModelSelection([catalog[3], ...catalog], draft).model, "z")
})

test("无可用对话模型时不指定模型与思考，不阻止普通发送", () => {
  assert.deepEqual(
    newModelSelection([], {
      model: "removed",
      depths: { removed: { enabled: false } },
    }),
    {}
  )
  assert.deepEqual(newModelSelection(catalog.slice(0, 2), {}), {})
})

test("可关闭则保留关闭，协议档位变化后重新选择有效档位", () => {
  const draft = { depths: { z: { enabled: false } } }
  assert.deepEqual(newModelSelection(catalog, draft).thinking, {
    enabled: false,
  })
  assert.deepEqual(
    newModelSelection([model("z", "text", ["low", "medium"])], draft).thinking,
    { enabled: true, effort: "low" }
  )
  assert.deepEqual(
    newModelSelection([model("z", "text", ["high"])], {}).thinking,
    { enabled: true, effort: "high" }
  )
})
