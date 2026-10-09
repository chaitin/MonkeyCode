import assert from 'node:assert/strict'
import test from 'node:test'
import { checkVisualPlan, parseStoryPages } from './check_visual_plan.mjs'

const story = `# PPT 类型
报告/总结

# 章节流程
结果 → 证据 → 细节 → 后续步骤

# 核心结论
行业增长已经从规模扩张转向质量提升，因此企业必须调整投资重点。

# 章节
## 1. 增长仍然存在，但结构已经发生变化
证明：收入、客户和区域数据共同证明增长结构变化。
- 页：封面 | cover | hero | 开场 | 核心结论 | 建立预期 | 进入目录 | 行业场景图片 | atmosphere | 不放正文
- 页：目录 | toc | transition | 路线 | 两章判断 | 说明结构 | 进入第一章 | 章节路径 | anchor | 不堆卡片
- 页：增长仍然存在，但结构已经发生变化 | transition | transition | 第一章 | 行业数据变化 | 进入证据 | 看收入 | 章节场景图片 | atmosphere | 不放正文
- 页：客户场景已经从扩张转向提效 | content | hero | 判断：客户更关注效率 | 客户访谈与采购数据共同显示效率优先级上升 | 产品必须围绕效率设计 | 下一页看规模变化 | 客户工作场景图片 | anchor | 禁止卡片墙
- 页：收入仍在增长，但增速已经趋于稳定 | content | supporting | 判断：增速趋稳 | 三年收入数据与增长率显示增长仍在继续但斜率下降 | 预算必须转向质量 | 下一页看区域差异 | 收入折线图 | evidence | 禁止百分比卡
- 页：核心区域贡献已经高于新增区域 | content | supporting | 判断：核心区域贡献更高 | 区域收入明细显示成熟区域贡献占比持续提升 | 应优先深耕核心区域 | 下一页总结结构 | 区域表格 | evidence | 禁止三卡
- 页：结构变化意味着经营方式必须同步调整 | content | supporting | 判断：经营方式要调整 | 客户、收入和区域证据指向同一方向 | 因此经营机制必须同步变化 | 下一章给出投资建议 | 因果图示 | evidence | 禁止列表
## 2. 投资重点必须从获客转向留存和效率
证明：单位经济和留存数据证明质量投资回报更高。
- 页：投资重点必须从获客转向留存和效率 | transition | transition | 第二章 | 单位经济改善 | 进入建议 | 看团队动作 | 团队协作场景图片 | atmosphere | 不放正文
- 页：一线团队需要用统一工具减少重复劳动 | content | hero | 判断：统一工具提高效率 | 工时记录与流程观察显示重复录入占用大量时间 | 应优先改造核心流程 | 下一页看留存 | 团队使用产品图片 | anchor | 禁止卡片墙
- 页：留存改善会比单纯获客带来更稳定增长 | content | supporting | 判断：留存更稳定 | cohort 数据显示留存改善对长期收入贡献更高 | 预算应向客户成功倾斜 | 下一页看投入比例 | 留存折线图 | evidence | 禁止百分比卡
- 页：预算分配应该提高产品和客户成功占比 | content | supporting | 判断：预算需要调整 | 部门投入与回报数据支持提高产品和客户成功预算 | 因此预算结构需要立即调整 | 下季度按新比例执行 | 预算表格 | evidence | 禁止三卡
- 页：先改流程再扩张，才能保持增长质量 | content | supporting | 判断：流程先于扩张 | 前述效率与留存证据已经形成完整闭环 | 立即启动核心流程改造 | 进入结束页 | 行动路径图示 | evidence | 禁止列表
- 页：结束 | ending | hero | 收束 | 两章已经证明结论 | 给出行动 | 结束 | 行动场景图片 | atmosphere | 不放新信息
`
const design = `# 配图
摄影
`
const pages = parseStoryPages(story)
const contentVisuals = ['image', 'chart', 'table', 'diagram', 'image', 'chart', 'table', 'diagram']
const sourceFor = { image: 'generated', chart: 'native-chart', table: 'html-table', diagram: 'html-svg' }
let contentIndex = 0
const validPlan = {
  version: 1,
  policy: 'balanced',
  pages: pages.map(page => {
    const visual_type = page.role === 'content' ? contentVisuals[contentIndex++] : page.role === 'ending' || page.role === 'cover' || page.role === 'transition' ? 'image' : 'diagram'
    const source = sourceFor[visual_type] ?? (visual_type === 'image' ? 'generated' : 'html-svg')
    return {
      slide_index: page.slide_index,
      title: page.title,
      visual_type,
      role: page.visual_role,
      source,
      description: `第${page.slide_index}页的独立视觉表达方案`,
      ...(source === 'generated' ? { prompt: `第${page.slide_index}页真实行业场景，统一摄影风格，大面积主体构图，不含文字和数字` } : {}),
      ...(source === 'native-chart' ? { chart_type: 'line' } : {}),
    }
  }),
}

test('平衡策略覆盖章节图片和连续页面视觉节奏', () => {
  assert.deepEqual(checkVisualPlan(story, design, validPlan), [])
})

test('拒绝图片过少、连续弱视觉和缺失生成提示词', () => {
  const sparse = structuredClone(validPlan)
  for (const page of sparse.pages) if (pages[page.slide_index - 1].role === 'content') {
    page.visual_type = 'table'
    page.source = 'html-table'
    delete page.prompt
    delete page.chart_type
  }
  const errors = checkVisualPlan(story, design, sparse)
  assert.ok(errors.some(error => error.includes('image cadence too sparse')))
  assert.ok(errors.some(error => error.includes('three consecutive weak-visual')))
  const missingPrompt = structuredClone(validPlan)
  delete missingPrompt.pages.find(page => page.source === 'generated').prompt
  assert.ok(checkVisualPlan(story, design, missingPrompt).some(error => error.includes('concrete prompt')))
})

test('无图策略只允许 DESIGN 配图为无', () => {
  const none = structuredClone(validPlan)
  none.policy = 'none'
  assert.ok(checkVisualPlan(story, design, none).some(error => error.includes('policy none')))
})
