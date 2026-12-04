import test from "node:test"
import assert from "node:assert/strict"
import { sidebarCompletions } from "../src/lib/device-sidebar-completions.ts"

const end = "2026-11-01T11:00:00Z",
  before = "2026-11-01T10:59:59Z"
function fixture() {
  const tracker = sidebarCompletions()
  const event = (seq, extra = {}, status = "idle") =>
    tracker.observe("s", {
      eventSeq: seq,
      state: { status, updatedAt: end },
      finish: true,
      ...extra,
    })
  const visible = (extra = {}, version = tracker.version) =>
    tracker
      .list([{ id: "s", status: "idle", updatedAt: end, ...extra }], version)
      .has("s")
  return { tracker, event, visible }
}
test("真实轮次成功后才提醒，旧快照、旧回执、历史空闲都不是新完成", () => {
  const { tracker, event, visible } = fixture()
  assert.equal(visible(), false)
  event(1, { finish: false })
  assert.equal(visible(), false)
  event(2)
  assert.equal(visible({}, 1), false)
  assert.equal(visible(), true)
  tracker.read("s", before)
  assert.equal(visible(), true)
  tracker.read("s", end)
  assert.equal(visible(), false)
  event(2)
  assert.equal(visible(), false)
  event(5, {}, "running")
  event(4)
  assert.equal(visible(), false)
  event(6)
  assert.equal(visible({ readAt: end }), false)
})
test("等待子代理与交互收尾，不把连续队列、定时收尾、错误或中断当成成功", () => {
  const { event, visible } = fixture()
  event(1)
  assert.equal(visible({ agentsRunning: true }), false)
  assert.equal(visible({ pendingInteraction: "permission" }), false)
  assert.equal(visible({ pendingInteraction: "question" }), false)
  assert.equal(visible(), true)
  event(2, { queueContinues: true })
  assert.equal(visible(), false)
  event(3, { scheduleFinished: true })
  assert.equal(visible(), false)
  event(4, {}, "error")
  assert.equal(visible(), false)
  event(5, {}, "interrupted")
  assert.equal(visible(), false)
})
test("目标暂停不报完成，后续普通轮次可正常提醒", () => {
  const { event, visible } = fixture()
  event(
    1,
    { finish: false, goalSummary: { status: "active", is_current: true } },
    "running"
  )
  event(2)
  assert.equal(visible({ goalStatus: "active" }), false)
  assert.equal(visible({ goalStatus: "paused" }), false)
  event(3, { finish: false }, "running")
  event(4)
  assert.equal(visible(), true)
})
