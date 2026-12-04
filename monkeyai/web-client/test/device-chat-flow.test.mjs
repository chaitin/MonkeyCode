import assert from "node:assert/strict"
import test from "node:test"
import {
  readHistory,
  finalReplyIndex,
  readJoinedHistory,
  mergeLatest,
  replyActivity,
} from "../src/lib/device-workspace.ts"
import { parseUserMarkdown } from "../src/lib/device-user-markdown.ts"

test("仅结束的助手答复可折叠过程，工具结束和会话空闲不代表回复结束", async () => {
  const history = async () => ({
    session: { id: "s", status: "idle" },
    toolCalls: { t: { title: "查找", status: "completed", output: "结果" } },
    messages: [
      {
        id: "a",
        role: "assistant",
        parts: [
          { type: "tool_call", toolCallId: "t" },
          { type: "error", reason: "异常" },
          { type: "text", text: "答复" },
        ],
      },
    ],
  })
  const {
    messages: [msg],
  } = await readHistory({ history }, "s")
  assert.deepEqual(
    msg.parts.map((p) => p.type),
    ["tool_call", "error", "text"]
  )
  assert.equal(msg.parts[0].output, "结果")
  assert.equal(finalReplyIndex(msg, false), 0)
  const ended = { ...msg, endedAt: 1000 }
  assert.equal(finalReplyIndex(ended, false), 2)
  assert.equal(finalReplyIndex(ended, true), 0)
  assert.equal(
    finalReplyIndex({ ...ended, parts: [...ended.parts, msg.parts[0]] }, false),
    0
  )
})
test("用户正文保留列表与链接原文，围栏代码不解析标题", () => {
  const blocks = parseUserMarkdown(
    "- [条目](地址)\n## 标题\n~~~js\n# 注释\n~~~"
  )
  assert.equal(blocks[0].lines[0][0].text, "- [条目](地址)")
  assert.equal(blocks[1].type, "heading")
  assert.equal(blocks[2].text, "# 注释")
})

test("重连跨过多页：补到已读区间，保留手动上翻的旧页，状态以最新快照为准", async () => {
  const ids = (a, b) =>
    Array.from({ length: b - a + 1 }, (_, i) => String(a + i))
  const calls = []
  const ch = {
    history: async (_id, cursor) => {
      calls.push(cursor)
      const end = cursor ? Number(cursor) : 135
      return {
        session: { id: "s", status: cursor ? "idle" : "running" },
        olderCursor: String(end - 30),
        messages: ids(end - 29, end).map((id) => ({
          id,
          role: "assistant",
          parts: [],
        })),
      }
    },
  }
  const fresh = await readJoinedHistory(
    ch,
    "s",
    new Set(ids(31, 60)),
    new AbortController().signal
  )
  const previous = { messages: ids(11, 60).map((id) => ({ id })), older: "10" }
  const joined = mergeLatest(previous, fresh)
  assert.deepEqual(calls, [undefined, "105", "75"])
  assert.deepEqual(
    joined.messages.map((m) => m.id),
    ids(11, 135)
  )
  assert.equal(joined.older, "10")
  assert.equal(fresh.status, "running")
})
test("补页游标循环不发布残缺时间线，后续刷新可重试", async () => {
  const ch = {
    history: async () => ({
      session: { id: "s" },
      messages: [],
      olderCursor: "same",
    }),
  }
  await assert.rejects(
    readJoinedHistory(ch, "s", new Set(["old"]), new AbortController().signal),
    /游标/
  )
})
test("运行提示只使用末条未结束的助手消息；快照标记正文已有错误时不重复展示", async () => {
  const tool = {
      type: "tool_call",
      name: "Read",
      status: "in_progress",
      title: "读取文件",
    },
    last = { role: "assistant", parts: [tool, { type: "text" }] }
  assert.equal(replyActivity("running", last), "正在读取文件…")
  assert.equal(
    replyActivity("running", { ...last, parts: [{ type: "thought" }] }),
    "正在思考…"
  )
  assert.equal(
    replyActivity("running", { ...last, parts: [{ type: "text" }] }),
    "正在回复…"
  )
  assert.equal(
    replyActivity("running", { ...last, endedAt: 100 }),
    "正在调用模型…"
  )
  assert.equal(replyActivity("idle", last), "")
  for (const inBody of [false, true]) {
    const ch = {
      history: async () => ({
        session: {
          id: "s",
          status: "error",
          lastError: "读取失败",
          lastErrorInTranscript: inBody,
        },
        messages: [],
      }),
    }
    assert.equal(
      (await readHistory(ch, "s")).sessionError,
      inBody ? "" : "读取失败"
    )
  }
})
