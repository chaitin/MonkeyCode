import test from 'node:test'
import assert from 'node:assert/strict'
import { readFile, access } from 'node:fs/promises'
const root = new URL('../', import.meta.url)
const workflow = JSON.parse(await readFile(new URL('skills/canvas-workflow/workflow.json', root), 'utf8'))

test('所有工作流跳转目标存在，步骤不重名', () => {
  for (const route of workflow.routes) {
    const ids = new Set(route.steps.map(step => step.id))
    assert.equal(ids.size, route.steps.length, route.id)
    for (const step of route.steps) for (const target of Object.values(step.transitions?.manual ?? {})) {
      assert.ok(ids.has(target) || ['completed', 'cancelled'].includes(target), route.id + ':' + target)
    }
  }
})

test('新建页面全部完成后必须先走查，不能直接交付', () => {
  const route = workflow.routes.find(route => route.id === 'create')
  const next = route.steps.find(step => step.id === 'next-page')
  assert.equal(next.transitions.manual.complete, 'journey-check')
  assert.match(next.instructions, /进入 journey-check/)
  const incoming = route.steps.filter(step => Object.values(step.transitions?.manual ?? {}).includes('deliver'))
  assert.deepEqual(incoming.map(step => step.id), ['journey-check'])
  const check = incoming[0]
  for (const result of ['verified', 'blocked', 'unverified']) assert.equal(check.transitions.manual[result], 'deliver')
  assert.match(check.instructions, /不得宣称完成验收/)
  assert.match(route.steps.find(step => step.id === 'deliver').instructions, /blocked 或 unverified/)
})

test('页面任务在选风格前确定，状态用例贯穿规划和验收', () => {
  const route = workflow.routes.find(route => route.id === 'create')
  assert.match(route.steps.find(step => step.id === 'understand').instructions, /选风格前.*成功条件/)
  assert.match(route.steps.find(step => step.id === 'plan-pages').instructions, /触发动作、预期反馈和恢复路径/)
  assert.match(route.steps.find(step => step.id === 'journey-check').instructions, /跨页跳转.*返回与输入保留/)
})

test('走查允许范围内修复，但不能重开评审周期规避上限', () => {
  const route = workflow.routes.find(route => route.id === 'create')
  const check = route.steps.find(step => step.id === 'journey-check')
  assert.equal(check.write_policy, 'canvas-product')
  assert.match(check.instructions, /仅修相关页面，重新提交、预览和评审/)
  assert.match(check.instructions, /最多三轮，不通过重开周期规避上限/)
})

test('非网页产物不强制执行网页任务走查', () => {
  const route = workflow.routes.find(route => route.id === 'create')
  const check = route.steps.find(step => step.id === 'journey-check')
  assert.match(check.instructions, /非网页产物记录不适用后用 verified/)
  assert.equal(check.transitions.manual.verified, 'deliver')
})

test('精修保持范围并回归验证，不把未测或失败写成通过', async () => {
  const refine = await readFile(new URL('skills/design-refine/SKILL.md', root), 'utf8')
  assert.match(refine, /允许修改.*必须保留/)
  const route = workflow.routes.find(route => route.id === 'refine')
  const deliver = route.steps.find(step => step.id === 'deliver')
  assert.match(deliver.instructions, /受影响的用户路径与状态用例/)
  assert.match(deliver.instructions, /三种视口回归/)
  assert.match(deliver.instructions, /工具不可用时明确未验证，核心路径失败不得宣称通过/)
})

test('全面重做通过显式退出并重新加载流程，不把取消步骤当作路由切换', async () => {
  const route = workflow.routes.find(route => route.id === 'refine')
  const scope = route.steps.find(step => step.id === 'scope')
  const canvas = await readFile(new URL('skills/canvas-workflow/SKILL.md', root), 'utf8')
  const refine = await readFile(new URL('skills/design-refine/SKILL.md', root), 'utf8')
  const prompt = await readFile(new URL('prompt.md', root), 'utf8')
  for (const text of [scope.instructions, canvas, refine, prompt]) {
    assert.match(text, /当前处于 refine route.*用户明确.*新方向或全面重做/)
    assert.match(text, /action=cancel.*evidence.*用户原话/)
    assert.match(text, /成功后.*Skill.*canvas-workflow.*select_route/)
    assert.match(text, /海报.*poster.*其他设计.*create/)
    assert.match(text, /不得.*complete_step.*cancelled/)
    assert.match(text, /不得.*工具失败.*评审未通过/)
    assert.match(text, /不删除已有产物.*不要求新建会话/)
  }
  for (const text of [scope.instructions, refine]) {
    assert.match(text, /仅评价不好看或没有科技感不等于要求全面重做/)
  }
  assert.doesNotMatch(scope.instructions, /应取消本 route/)
})

test('评审区分截图、操作与主观判断，不虚构独立验证', async () => {
  const review = await readFile(new URL('skills/design-review/SKILL.md', root), 'utf8')
  assert.match(review, /五视角不等于五次独立验证/)
  assert.match(review, /截图不能单独证明按钮可用或键盘可达/)
  assert.match(review, /现有工具无法测量或操作时，明确未验证及原因/)
})

test('工作流引用的本地技能均存在', async () => {
  for (const route of workflow.routes) for (const step of route.steps) for (const skill of step.skills ?? []) {
    await access(new URL('skills/' + skill + '/SKILL.md', root))
  }
})
