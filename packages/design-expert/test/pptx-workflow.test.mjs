import test from 'node:test'
import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'

const root = new URL('../', import.meta.url)
const workflow = JSON.parse(await readFile(new URL('skills/ppt-designer/workflow.json', root), 'utf8'))
const route = workflow.routes.find(route => route.id === 'create-deck')
const step = id => route.steps.find(step => step.id === id)
const exporter = 'mcp__monkeyai-canvas__canvas_export_pptx'
const present = 'mcp__monkey_deliverables__present_files'

test('PPT 所有转移与实际前置步骤有效', () => {
  for (const route of workflow.routes) {
    const ids = new Set(route.steps.map(step => step.id))
    assert.equal(ids.size, route.steps.length)
    for (const step of route.steps) {
      for (const target of [...Object.values(step.transitions.manual ?? {}), ...(step.transitions.tools ?? []).map(item => item.target), ...[step.unavailable_target].filter(Boolean)]) {
        assert.ok(ids.has(target) || ['completed', 'cancelled'].includes(target), route.id + ':' + target)
      }
      for (const outcome of Object.keys(step.outcome_prerequisites ?? {})) assert.ok(step.transitions.manual[outcome])
    }
  }
})

test('新建和局部修改共用必经导出与交付，不重走前期确认', () => {
  assert.equal(step('understand').transitions.manual.revise, 'inspect-revision')
  assert.equal(step('inspect-revision').transitions.manual.ready, 'revise-deck')
  assert.equal(step('revise-deck').transitions.manual.committed, 'review-revision')
  assert.equal(step('review-revision').transitions.manual.passed, 'prepare-export')
  assert.equal(step('next-slide').transitions.manual.complete, 'prepare-export')
  assert.match(step('understand').instructions, /不重跑研究、大纲和风格确认/)
})

test('四次导出只能凭真实执行回执自动推进，每步一次且先检查清单', () => {
  for (const [id, prepare, next] of [['export', 'prepare-export', 'verify-export'], ...[1, 2, 3].map(n => [`reexport-${n}`, `prepare-reexport-${n}`, `verify-repair-${n}`])]) {
    const current = step(id)
    assert.equal(step(prepare).transitions.manual.ready, id)
    assert.deepEqual(current.tool_prerequisites[exporter], [[`outcome:${prepare}:ready`]])
    assert.equal(current.tool_limits[exporter], 1)
    assert.equal(current.transitions.manual.exported, undefined, '不能用文字声称已导出')
    assert.deepEqual(current.transitions.tools, [{ tool: exporter, field: 'exported', equals: 'true', target: next }])
    assert.equal(current.unavailable_target, 'deliver-blocker')
  }
  for (const name of ['observe', 'deck-product']) assert.ok(workflow.write_policies[name].block_tools.includes(exporter))
})

test('交付必须登记真实成果并请求现有预览，不把生成留给用户', () => {
  for (const id of ['deliver', 'deliver-with-issues']) {
    assert.deepEqual(step(id).outcome_prerequisites.completed, [[present]])
    assert.match(step(id).instructions, /present_files.*display=auto/)
    assert.match(step(id).instructions, /用户明确不要打开时用 none/)
    assert.match(step(id).instructions, /不要求用户点击按钮生成/)
  }
  assert.equal(step('verify-repair-3').transitions.manual.revise, 'deliver-with-issues')
  assert.equal(step('verify-repair-3').transitions.manual.blocked, 'deliver-with-issues')
})
