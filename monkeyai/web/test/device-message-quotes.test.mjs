import test from "node:test"
import assert from "node:assert/strict"
import {
  appendQuote,
  deviceQuoteLimit,
  quoteFromMessage,
} from "../src/lib/device-message-quotes.ts"
import {
  composerDrafts,
  draftKey,
} from "../src/pages/client/composer-drafts.ts"
import { sendMessage } from "../src/lib/device-workspace.ts"

const source = { id: "a", role: "user", at: 1720000000000 }
const quote = quoteFromMessage("s", source, [
  { type: "text", text: "**原文**\n\n设计偏好：不要引用" },
  { type: "tool_call", text: "不要引用" },
])
test("源消息身份和原文随队列提交，能力不够或跨会话时不发包", async () => {
  const requests = []
  const channel = {
    canWrite: true,
    quoteLimit: deviceQuoteLimit({
      agentCapabilities: {
        _meta: { messageQuotes: { version: 1, multiple: true } },
      },
    }),
    request: async (method, p) => {
      requests.push(p)
      return { sessionId: p.sessionId }
    },
  }
  assert.equal(quote.text, "**原文**")
  assert.equal(
    quoteFromMessage("s", source, [{ type: "error", reason: "诊断" }]),
    undefined
  )
  const first = appendQuote([], quote, "s", channel.quoteLimit),
    second = { ...quote, messageId: "b", role: "assistant" }
  assert.equal(appendQuote(first, quote, "s", 1), first)
  assert.throws(() => appendQuote(first, second, "s", 1))
  assert.throws(() =>
    appendQuote(first, { ...second, text: "甲".repeat(64000) }, "s", 16)
  )
  await sendMessage(channel, "s", "追问", first)
  await sendMessage(channel, "s", "再问", [quote, second])
  assert.deepEqual(
    requests.map(({ text, quote, quotes }) => ({ text, quote, quotes })),
    [
      { text: "追问", quote, quotes: undefined },
      { text: "再问", quote: undefined, quotes: [quote, second] },
    ]
  )
  await assert.rejects(sendMessage(channel, "other", "提问", first))
  await assert.rejects(sendMessage(channel, "s", " ", first))
  await assert.rejects(
    sendMessage({ ...channel, quoteLimit: 0 }, "s", "提问", first)
  )
  assert.equal(requests.length, 2)
})
test("仅有引用也能恢复草稿，未确认的引用与发送期间输入的新草稿分开", () => {
  const keys = new Map(),
    storage = {
      getItem: (k) => keys.get(k),
      setItem: (k, v) => keys.set(k, v),
      removeItem: (k) => keys.delete(k),
    }
  const original = Object.getOwnPropertyDescriptor(globalThis, "localStorage")
  Object.defineProperty(globalThis, "localStorage", {
    configurable: true,
    value: storage,
  })
  try {
    const key = draftKey("user", "machine", "s", ""),
      other = draftKey("user", "machine", "other", "")
    const drafts = composerDrafts()
    drafts.update(key, { quotes: [quote] })
    assert.deepEqual(composerDrafts().read(key).quotes, [quote])
    assert.equal(drafts.read(other).quotes, undefined)
    drafts.begin(key, "正在发送", [quote])
    drafts.update(key, { text: "新草稿" })
    drafts.settle(key, false)
    assert.deepEqual(composerDrafts().read(key).pendingQuotes, [quote])
    assert.equal(drafts.read(key).text, "新草稿")
    drafts.settle(key, true)
    assert.equal(drafts.read(key).pendingQuotes, undefined)
    assert.equal(drafts.read(key).text, "新草稿")
  } finally {
    if (original) Object.defineProperty(globalThis, "localStorage", original)
    else delete globalThis.localStorage
  }
})
