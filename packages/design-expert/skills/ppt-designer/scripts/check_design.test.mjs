import assert from 'node:assert/strict'
import { checkDesign, checkTemplateDesign } from './check_design.mjs'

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
const templateDesign = `# 色板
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
通用

# 来源
example.pptx；分析全部联系表。

# 字号层级
标题约 32–40px，正文约 18–24px，均为视觉推断。

# 画布与留白
宽屏画布，四周保留稳定安全区。

# 版式规律
封面、章节页和正文页使用不同结构。

# 图表与表格
图表使用主色与强调色，弱化网格线。

# 图片处理
图片使用等比例裁切。

# 重复装饰
页脚重复细线和页码。

# 避免项
避免高饱和渐变和密集卡片。

# 不确定项
字体名称与精确字号需通过 OOXML 进一步确认。
`
assert.deepEqual(checkTemplateDesign(templateDesign), [])
assert.ok(checkTemplateDesign(templateDesign.replace('# 版式规律\n封面、章节页和正文页使用不同结构。\n', '')).some(error => error.includes('版式规律')))
console.log('check_design ok')
