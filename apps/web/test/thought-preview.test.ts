/**
 * [INPUT]: 依赖 features/sessions/thought-preview 的 thoughtTail。
 * [OUTPUT]: 验证思考预览只留最新一截、去掉 Markdown 标记、按显示宽度截取并标出截断。
 * [POS]: 进行中思考行预览的单元测试。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { thoughtTail } from '../src/features/sessions/thought-preview.ts'

test('short thoughts are shown whole on one line without Markdown marks', () => {
  assert.equal(thoughtTail('先看一眼工作区里有什么。'), '先看一眼工作区里有什么。')
  assert.equal(thoughtTail('## 计划\n- **读取** `App.jsx`\n- 然后改 [样式](https://example.invalid)\n\n> 注意边界'), '计划 读取 App.jsx 然后改 样式 注意边界')
  assert.equal(thoughtTail('   \n\n  '), '')
})

test('long thoughts keep only the newest part, counting wide characters double', () => {
  const chinese = thoughtTail('界面太丑了，需要整体重新设计。'.repeat(20) + '下一步打开浏览器检查渲染结果', 40)
  assert.ok(chinese.startsWith('…'))
  assert.ok(chinese.endsWith('下一步打开浏览器检查渲染结果'))
  // 40 格：中文字符各算两格，加省略号最多 21 个字符
  assert.ok(Array.from(chinese).length <= 21, chinese)
  const english = thoughtTail('The user wants a candy style. '.repeat(20) + 'Next I will open the preview', 40)
  assert.ok(english.startsWith('…'))
  assert.ok(english.endsWith('Next I will open the preview'))
  assert.ok(Array.from(english).length <= 41, english)
})

test('only the end of a very long thought is processed and the cut is still marked', () => {
  const long = 'x'.repeat(100_000) + ' 最后一句'
  assert.equal(thoughtTail(long, 10), '…x 最后一句')
  // 表情等补充平面字符不会被从中间切开
  assert.equal(thoughtTail('开头' + '😀'.repeat(3), 3), '…😀😀😀')
})
