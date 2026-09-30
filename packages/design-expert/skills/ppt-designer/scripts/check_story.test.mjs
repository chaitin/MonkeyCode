import assert from 'node:assert/strict'
import { checkStory } from './check_story.mjs'

const good = `# 核心结论
客人还没看菜就被迫扫码，所以应该先给完整菜单，再决定要不要留下。

# 章节
## 1. 扫码发生在决定之前，所以流失不是结账问题
证明：核心结论里的流失发生在进店前，不是结账时。
- 页：封面 | cover | hero | 开场
- 页：目录 | toc | transition | 三章
- 页：扫码发生在决定之前，所以流失不是结账问题 | transition | transition | 章
- 页：客人还没看菜就离开，所以先扫码会丢掉犹豫的人 | content | supporting | 判断：流失点在进店前，不在结账
## 2. 先看菜单再决定，转化才会高于先扫码
证明：因此核心结论要求先给完整菜单。
- 页：先看菜单再决定，转化才会高于先扫码 | transition | transition | 章
- 页：应该先给出完整菜单，犹豫的客人才会留下 | content | supporting | 判断：菜单可见性先于扫码动作
- 页：结束 | ending | hero | 收束
`
assert.deepEqual(checkStory(good), [])

const topicList = `# 核心结论
OhMyFood

# 章节
## 1. 公司介绍
证明：介绍公司
- 页：封面 | cover | hero | 开场
- 页：公司介绍 | content | supporting | 判断：这是介绍
- 页：结束 | ending | supporting | 收束
`
const errors = checkStory(topicList)
assert.ok(errors.some(item => item.includes('核心结论')))
assert.ok(errors.some(item => item.includes('栏目名')))
console.log('check_story ok')
