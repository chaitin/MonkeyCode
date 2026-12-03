import React from "react"
import { createRoot } from "react-dom/client"
import { DeviceConversation } from "../../src/pages/client/device-conversation"
import "../../src/index.css"
const root = createRoot(document.getElementById("root")),
  ready = () => {}
const msg = (id, text) => ({
  id,
  role: "assistant",
  parts: [{ type: "text", text }],
})
const messages = Array.from({ length: 29 }, (_, i) =>
  msg(String(i), "历史记录 " + i)
)
messages.push(
  {
    id: "reply",
    role: "assistant",
    startedAt: 1000,
    endedAt: 4000,
    parts: [
      { type: "text", text: "先查记录" },
      { type: "tool_call", toolCallId: "a" },
      { type: "tool_call", toolCallId: "batch" },
      { type: "tool_call", toolCallId: "child1" },
      { type: "tool_call", toolCallId: "child2" },
      { type: "tool_call", toolCallId: "single" },
      { type: "tool_call", toolCallId: "failedChild" },
      { type: "error", reason: "记录缺失", rawError: "原始诊断" },
      { type: "text", text: "## 最终答复\n~~~js\nconst n = 1\n~~~" },
    ],
  },
  {
    id: "active",
    role: "assistant",
    parts: [{ type: "tool_call", toolCallId: "b" }],
  }
)
let listener
const channel = {
  canWrite: false,
  listen(fn) {
    listener = fn
    return () => {}
  },
  async history(id, cursor) {
    if (cursor) await window.waitOlder()
    return {
      session: { id, status: "running" },
      olderCursor: cursor ? null : "older",
      messages: cursor ? [msg("early", "更早的记录")] : messages,
      toolCalls: {
        a: { name: "查找", status: "failed" },
        single: { name: "ExecuteCode", status: "completed" },
        failedChild: {
          name: "Read",
          title: "失败子调用",
          parentToolCallId: "single",
          status: "failed",
          output: "没有找到文件",
        },
        batch: { name: "ExecuteCode", status: "completed" },
        child1: {
          parentToolCallId: "batch",
          name: "TaskOutput",
          status: "completed",
          output: "子任务结果",
        },
        child2: {
          parentToolCallId: "batch",
          name: "Read",
          status: "completed",
        },
        b: {
          title: "读取文件",
          status: "in_progress",
          output: "已读取部分内容",
        },
      },
    }
  },
}
window.connect = (online) =>
  root.render(
    <DeviceConversation
      session="s"
      channel={online ? { ...channel } : undefined}
      onReady={ready}
    />
  )
window.append = () => {
  messages.push(msg("new", "新增回复"))
  listener("session/update", "s")
}
// 模拟重连前后的普通历史页：设备每次最多返回 30 条，只有旧页给出上一页游标。
window.advanceOffline = () => {
  const base = [msg("early", "更早的记录"), ...messages]
  const incoming = Array.from({ length: 75 }, (_, i) =>
    msg("gap-" + i, "补读消息 " + i)
  )
  incoming[74] = {
    ...incoming[74],
    role: "user",
    at: 1700000000000,
    parts: [{ type: "text", text: "阅读上下文。".repeat(40) + "最后一行" }],
  }
  const all = [...base, ...incoming]
  channel.history = async (id, cursor) => {
    const end = cursor ? Number(cursor) : all.length,
      start = Math.max(0, end - 30)
    return {
      session: { id, status: "idle", lastError: "设备报告的会话错误" },
      messages: all.slice(start, end),
      olderCursor: start ? String(start) : null,
    }
  }
}
window.connect(true)
