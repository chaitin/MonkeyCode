/**
 * [INPUT]: 内置成果工具的真实参数、双语动作和独立交付投影。
 * [OUTPUT]: 验证友好动作名、目标摘要和不从工具结果伪造卡片。
 * [POS]: 纯展示回归，不执行文件或网络操作。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
import assert from 'node:assert/strict'
import test from 'node:test'
import { describeTool } from '../src/entities/tool-call/presentation.ts'
import zh from '../src/shared/i18n/locales/zh-CN.ts'
import en from '../src/shared/i18n/locales/en-US.ts'
test('内置成果工具显示交付动作，且不把参数路径变成自动导航', () => {
  const input = { items: [{ target: '/repo/output/report.pdf', title: '分析报告' }, { target: '/private/cache/chart.png' }], display: 'auto' }
  const before = structuredClone(input)
  const shown = describeTool({ name: 'PresentFiles', title: 'PresentFiles', input }, '/repo')
  assert.equal(shown.action, 'presentFiles')
  assert.equal(shown.summary, '分析报告, chart.png')
  assert.equal(shown.target, undefined)
  assert.deepEqual(input, before)
  assert.equal(zh.tools.actions.presentFiles, '交付成果')
  assert.equal(en.tools.actions.presentFiles, 'Deliver files')
})
