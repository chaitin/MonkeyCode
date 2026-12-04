import test from "node:test"
import assert from "node:assert/strict"
import { readHistory } from "../src/lib/device-workspace.ts"

test("只读快照按设备顺序恢复计划，更新和移除不会沿用上一次的步骤", async () => {
  const session = { id: "active", status: "running" }
  const messages = [
    {
      id: "m",
      role: "assistant",
      parts: [{ type: "text", text: "1. 不从消息猜计划" }],
    },
  ]
  const ch = { canWrite: false, history: async () => ({ session, messages }) }
  const steps = [
    { content: "已核对", status: "completed" },
    { content: "正在核对", status: "in_progress" },
    { content: "等候", status: "pending" },
  ]
  session.plan = steps.map((step) => ({ ...step, priority: "medium" }))
  assert.deepEqual((await readHistory(ch, "active")).plan, steps)
  session.plan[1].status = "completed"
  assert.equal((await readHistory(ch, "active")).plan[1].status, "completed")
  for (const plan of [
    [],
    null,
    [steps[0], { content: "无效状态", status: "other" }],
  ]) {
    session.plan = plan
    const page = await readHistory(ch, "active")
    assert.deepEqual(page.plan, [])
    assert.equal(page.messages[0].text, messages[0].parts[0].text)
  }
  delete session.plan
  assert.deepEqual((await readHistory(ch, "active")).plan, [])
  await assert.rejects(readHistory(ch, "other"), /会话消息无效/)
})
