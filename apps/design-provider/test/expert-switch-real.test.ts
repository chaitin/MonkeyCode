// [INPUT]: 依赖已编译的真实引擎、Go runtime 和真实设计能力；模型服务不参与。
// [OUTPUT]: 验证同任务双向切换、画布产物与确认选择保留，并覆盖能力及运行时重启。
// [POS]: 完整手动切换集成回归；设置 MONKEYAI_REAL_EXPERT_SWITCH=1 显式运行。
// [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import type { CanvasDocument, DesignTaskState, SessionHistoryPage, SessionResourceState } from '@monkeyai/protocol'
import { ENGINE_BIN } from '../../../packages/contract/src/launch.ts'
import { startDesign } from './harness.ts'

test('real engine switches executors without replacing task assets and restores after restart', { skip: process.env.MONKEYAI_REAL_EXPERT_SWITCH !== '1', timeout: 120_000 }, async t => {
  const f = await startDesign(t, { engineBin: ENGINE_BIN })
  const client = f.client('expert-switch-ui')
  await client.init()
  const sessionId = await client.newSession()
  const switchTo = async (expertId: string) => {
    const page = await client.agent.request<SessionHistoryPage>('_monkeyai/session/messages', { sessionId })
    return client.agent.request<{ expertId: string }>('_monkeyai/session/expert/set', { sessionId, expertId, _meta: { expectedRevision: page.session.configurationRevision ?? 0 } })
  }
  assert.equal((await switchTo('monkeyai-design')).expertId, 'monkeyai-design')
  const designResources = await client.agent.request<SessionResourceState>('_monkeyai/session/resources', { sessionId })
  const executionResources = () => readFileSync(join(f.profileDir, 'runtime/ohmyagent/sessions', sessionId, 'messages.jsonl'), 'utf8').trim().split(String.fromCharCode(10)).map(line => JSON.parse(line)).reverse().find(record => record.execution_resources)?.execution_resources
  const designExecution = executionResources()
  assert.ok(designExecution.prompt_sha256)
  assert.ok(designExecution.rules.length > 0)
  assert.ok(designExecution.skills.length > 0)
  const designSkillCount = designResources.snapshot!.items.filter(item => item.kind === 'skill' && item.enabled).length
  assert.ok(designSkillCount > 0, '真实设计执行器加载技能目录')
  const state = await f.ui<DesignTaskState>('design_state', { sessionId })
  assert.ok(state.canvasId)
  const created = await f.ui<{ nodeIds: string[] }>('canvas_create_html', { sessionId, x: 100, y: 150, width: 800, height: 600 })
  assert.equal(created.nodeIds.length, 1)
  await f.ui('design_style_decision', { sessionId, decision: 'skipped' })
  const canvasPath = join(f.workspace, state.localDesignPath, 'canvas.json')
  const contextPath = join(f.workspace, state.localDesignPath, 'design-context.json')
  const bytes = readFileSync(canvasPath, 'utf8')
  const confirmed = readFileSync(contextPath, 'utf8')
  for (const expertId of ['', 'monkeyai-design', '']) {
    assert.equal((await switchTo(expertId)).expertId, expertId)
    const resources = await client.agent.request<SessionResourceState>('_monkeyai/session/resources', { sessionId })
    assert.equal(resources.expert?.id ?? '', expertId)
    const execution = executionResources()
    assert.equal(execution.expert_id ?? '', expertId)
    assert.equal(execution.prompt_sha256, expertId ? designExecution.prompt_sha256 : '')
    assert.equal(execution.model_explicit, designExecution.model_explicit)
    assert.ok(resources.snapshot)
    const skillCount = resources.snapshot.items.filter(item => item.kind === 'skill' && item.enabled).length
    if (expertId) assert.equal(skillCount, designSkillCount)
    else assert.ok(skillCount < designSkillCount, '编码执行器不会沿用设计技能目录')
    assert.equal(readFileSync(canvasPath, 'utf8'), bytes)
    assert.equal(readFileSync(contextPath, 'utf8'), confirmed)
    assert.equal((await f.ui<DesignTaskState>('design_state', { sessionId })).canvasId, state.canvasId)
  }
  await f.restartDesign()
  const freshUi = await f.freshUi()
  assert.equal((await freshUi<DesignTaskState>('design_state', { sessionId })).canvasId, state.canvasId)
  assert.equal(readFileSync(canvasPath, 'utf8'), bytes)
  await client.close()
  await f.close()
  const restarted = await startDesign(t, { root: f.root, engineBin: ENGINE_BIN })
  const resumed = restarted.client('resumed-expert-switch-ui')
  await resumed.init()
  await resumed.load(sessionId)
  const page = await resumed.agent.request<SessionHistoryPage>('_monkeyai/session/messages', { sessionId })
  assert.equal(page.session.expertId ?? '', '')
  assert.equal(page.session.cwd, f.workspace)
  assert.equal(page.session.capabilities?.design?.canvasId, state.canvasId)
  assert.equal(page.messages.length, 0, '切换和恢复不得合成或重发用户消息')
  const result = await resumed.agent.request<{ expertId: string }>('_monkeyai/session/expert/set', { sessionId, expertId: 'monkeyai-design' })
  assert.equal(result.expertId, 'monkeyai-design')
  assert.equal(readFileSync(canvasPath, 'utf8'), bytes)
  assert.equal(readFileSync(contextPath, 'utf8'), confirmed)
  assert.equal((JSON.parse(bytes) as CanvasDocument).nodes[0]!.id, created.nodeIds[0])
})
