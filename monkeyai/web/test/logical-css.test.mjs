import assert from "node:assert/strict"
import test from "node:test"
import postcss from "postcss"
import logicalFallbacks from "../scripts/postcss-logical-fallbacks.cjs"
import config from "../postcss.config.cjs"

const declarations = (rule) => Object.fromEntries(
  rule.nodes.filter((node) => node.type === "decl").map((node) => [node.prop, node.value]),
)

test("旧浏览器回退按页面方向镜像，现代浏览器保留原生逻辑属性", async () => {
  const input = `@media (min-width: 320px) {
    .probe:hover, .other {
      inset-inline-start: 4px;
      inset-inline-end: 16px !important;
      border-start-start-radius: 1px;
      border-start-end-radius: 2px;
      border-end-start-radius: 3px;
      border-end-end-radius: 4px;
      margin-inline-start: auto;
      padding-inline-end: 8px;
    }
  }`
  const { root } = await postcss([logicalFallbacks]).process(input, { from: undefined })
  const media = root.first
  assert.equal(media.name, "media")
  const native = media.first
  assert.deepEqual(declarations(native), {
    "inset-inline-start": "4px", "inset-inline-end": "16px",
    "border-start-start-radius": "1px", "border-start-end-radius": "2px",
    "border-end-start-radius": "3px", "border-end-end-radius": "4px",
    "margin-inline-start": "auto", "padding-inline-end": "8px",
  })
  for (const fallback of media.nodes.slice(1)) {
    assert.equal(fallback.name, "supports")
    assert.match(fallback.params, /^not \(/)
    const [ltr, rtl] = fallback.nodes
    assert.deepEqual(ltr.selectors, ['html:not([dir="rtl"]) .probe:hover', 'html:not([dir="rtl"]) .other'])
    assert.deepEqual(rtl.selectors, ['html[dir="rtl"] .probe:hover', 'html[dir="rtl"] .other'])
    if (fallback.params.includes("inset")) {
      assert.deepEqual(declarations(ltr), { left: "4px", right: "16px" })
      assert.deepEqual(declarations(rtl), { right: "4px", left: "16px" })
      assert.equal(ltr.last.important, true)
      assert.equal(rtl.last.important, true)
    } else {
      assert.deepEqual(declarations(ltr), {
        "border-top-left-radius": "1px", "border-top-right-radius": "2px",
        "border-bottom-left-radius": "3px", "border-bottom-right-radius": "4px",
      })
      assert.deepEqual(declarations(rtl), {
        "border-top-right-radius": "1px", "border-top-left-radius": "2px",
        "border-bottom-right-radius": "3px", "border-bottom-left-radius": "4px",
      })
    }
  }
  assert.equal(media.nodes.length, 3)
})

test("遮罩定位兼容一至四值 inset，保留表达式和 important", async () => {
  for (const [value, expected] of [
    ["0", ["0", "0", "0", "0"]],
    ["1px 2px", ["1px", "2px", "1px", "2px"]],
    ["1px 2px 3px", ["1px", "2px", "3px", "2px"]],
    ["1px 2px 3px 4px", ["1px", "2px", "3px", "4px"]],
    ["calc(50% - 1rem)", Array(4).fill("calc(50% - 1rem)")],
  ]) {
    const { root } = await postcss([logicalFallbacks]).process(`.overlay { inset: ${value} !important; }`, { from: undefined })
    assert.deepEqual(root.first.nodes.slice(0, 4).map(({ prop, value, important }) => [prop, value, important]),
      ["top", "right", "bottom", "left"].map((prop, i) => [prop, expected[i], true]))
    assert.equal(root.first.last.prop, "inset")
    assert.equal(root.first.last.value, value)
  }
})

test("完整生产 CSS 流程不把 RTL 逻辑定位固化为 LTR", async () => {
  const { root } = await postcss(config.plugins).process(
    '.dialog-close { inset-inline-end: 16px; padding-inline-start: 8px; }',
    { from: undefined },
  )
  let nativeCount = 0
  let rtlCount = 0
  root.walkRules((rule) => {
    if (rule.selector === ".dialog-close") {
      assert.deepEqual(declarations(rule), { "inset-inline-end": "16px", "padding-inline-start": "8px" })
      nativeCount++
    }
    if (rule.selector === 'html[dir="rtl"] .dialog-close') {
      assert.deepEqual(declarations(rule), { left: "16px" })
      assert.equal(rule.parent.name, "supports")
      assert.equal(rule.parent.params, "not (inset-inline-start: 0)")
      rtlCount++
    }
  })
  assert.equal(nativeCount, 1)
  assert.equal(rtlCount, 1)
})
