import assert from 'node:assert/strict'
import { checkStory } from './check_story.mjs'

const good = `# PPT 类型
产品/销售

# 章节流程
痛点 → 解决方案 → 价值 → 证明 → 行动号召

# 核心结论
客人还没看菜就被迫扫码，所以应该先给完整菜单，再决定要不要留下。

# 章节
## 1. 扫码发生在决定之前，所以流失不是结账问题
证明：核心结论里的流失发生在进店前，不是结账时。
- 页：封面 | cover | hero | 核心结论开场 | 用户需要先知道要解决什么 | 建立问题意识 | 开场后进入章节地图 | 图形：问题入口 | anchor | 不放正文卡片
- 页：目录 | toc | transition | 告诉用户后面如何证明结论 | 三个章节判断 | 让观众知道论证路线 | 目录后进入第一章 | 图示：章节路径 | anchor | 不堆正文
- 页：扫码发生在决定之前，所以流失不是结账问题 | transition | transition | 第一章判断 | 流失发生在进店前的观察 | 把问题从结账移到入口 | 下一页解释证据 | 图示：入口到流失 | anchor | 不放四卡片
- 页：客人还没看菜就离开，所以先扫码会丢掉犹豫的人 | content | supporting | 判断：流失点在进店前，不在结账 | 两个入口访谈和离店数据都显示用户尚未浏览菜单 | 因此先扫码会损失仍在犹豫的用户 | 证据确认问题发生在扫码之前 | 图表：入口流失对比 | evidence | 禁止三张等宽卡
## 2. 先看菜单再决定，转化才会高于先扫码
证明：因此核心结论要求先给完整菜单。
- 页：先看菜单再决定，转化才会高于先扫码 | transition | transition | 第二章判断 | 菜单可见性影响决策信任 | 因此要先展示菜单 | 下一页给出产品动作 | 图示：菜单预览流程 | anchor | 不放空泛口号
- 页：应该先给出完整菜单，犹豫的客人才会留下 | content | supporting | 判断：菜单可见性先于扫码动作 | 菜单预览实验的转化率高于先扫码入口 | 产品应该先展示菜单再引导绑定 | 下一页收束为入口改造建议 | 图表：转化率前后对比 | evidence | 禁止只放百分比
- 页：结束 | ending | hero | 回收核心结论并给出动作 | 前两章已经证明问题和方案 | 让观众知道下一步先改入口 | 结束 | 图形：行动路径 | anchor | 不放新信息
`
assert.deepEqual(checkStory(good), [])

const topicList = `# 核心结论
OhMyFood

# 章节
## 1. 公司介绍
证明：介绍公司
- 页：封面 | cover | hero | 核心结论开场 | 用户需要先知道要解决什么 | 建立问题意识 | 开场后进入章节地图 | 图形：问题入口 | anchor | 不放正文卡片
- 页：公司介绍 | content | supporting | 这是介绍 | 公司资料 | 让观众认识公司 | 接下来介绍产品 | 图示：公司结构 | anchor | 三张等宽卡
- 页：结束 | ending | supporting | 结束 | 已有信息 | 收束 | 结束 | 不放新信息
`
const errors = checkStory(topicList)
assert.ok(errors.some(item => item.includes('核心结论')))
assert.ok(errors.some(item => item.includes('栏目名')))
console.log('check_story ok')
