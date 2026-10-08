import assert from 'node:assert/strict'
import { checkDesign } from './check_design.mjs'

assert.deepEqual(checkDesign(`# 色板
主色 #061F32
强调色 #08A6F6
背景 #F7F8FA
文本 #1A1A1A

# 字体
标题 苹方
正文 苹方

# 组件
圆角 8px
阴影 轻

# 密度
汇报

# 配图
风格 摄影

# 分支
咨询
`), [])
assert.ok(checkDesign('# 色板\n好看\n').length > 0)
console.log('check_design ok')
