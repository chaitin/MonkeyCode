import assert from "node:assert/strict"
import test from "node:test"
import {
  lastBalance,
  readBalance,
  rememberBalance,
} from "../src/lib/workspace-balance.ts"

test("余额可以在本标签页恢复，不会跨账号显示，清除后不可恢复", (t) => {
  let saved = null
  const descriptor = Object.getOwnPropertyDescriptor(
    globalThis,
    "sessionStorage"
  )
  Object.defineProperty(globalThis, "sessionStorage", {
    configurable: true,
    value: {
      getItem: () => saved,
      setItem: (_, value) => {
        saved = value
      },
      removeItem: () => {
        saved = null
      },
    },
  })
  t.after(() => {
    if (descriptor)
      Object.defineProperty(globalThis, "sessionStorage", descriptor)
    else delete globalThis.sessionStorage
  })
  const overview = readBalance(
    { user_id: "a", balance: "-0.000001", quota: "0.00" },
    "a"
  )
  assert.ok(overview)
  rememberBalance(overview)
  assert.deepEqual(lastBalance("a"), overview)
  assert.equal(lastBalance("b"), null)
  rememberBalance(null)
  assert.equal(lastBalance("a"), null)
  saved = '{"user_id":"a","balance":"无效","quota":"0"}'
  assert.equal(lastBalance("a"), null)
})
