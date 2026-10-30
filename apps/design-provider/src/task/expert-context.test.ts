// [INPUT]: 依赖真实画布存储、设计任务创建和专家交接文件。
// [OUTPUT]: 验证重复创建恢复同一画布，保留产物与决策，拒绝跨任务引用。
// [POS]: 专家切换的任务资产回归；不连接模型服务。
// [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { initializeDesignTask } from './task.ts'
import { ensureImplementationContext, existingDesignWorkspace, rememberDesignWorkspace } from './expert-context.ts'
import { CanvasStore } from '../canvas/store.ts'
import type { DesignPayload } from '../sessions.ts'

const selection = { templateRef: null, designSystemRef: null, mediaModelId: null }

test('switching roles and recreating the provider preserve the canvas and confirmed decisions', async t => {
  const cwd = mkdtempSync(join(tmpdir(), 'expert-canvas-'))
  t.after(() => rmSync(cwd, { recursive: true, force: true }))
  const state = await initializeDesignTask(cwd, 'task-1', selection)
  const payload: DesignPayload = { ...selection, canvasId: state.canvasId, localDesignPath: state.localDesignPath, profile: 'default' }
  const input = { workspace: cwd, canvasId: state.canvasId! }
  const store = new CanvasStore()
  store.apply(input, { type: 'node.create', node: { id: 'approved-image', type: 'image', x: 20, y: 30, width: 800, height: 600, zIndex: 1, source: 'assets/images/original.png', title: 'User-approved design' } })
  const contextPath = join(cwd, state.localDesignPath, 'design-context.json')
  const context = JSON.parse(readFileSync(contextPath, 'utf8'))
  context.userDecision = 'Keep this layout'
  writeFileSync(contextPath, JSON.stringify(context))
  const canvasBytes = readFileSync(join(cwd, state.localDesignPath, 'canvas.json'), 'utf8')
  const contextBytes = readFileSync(contextPath, 'utf8')
  rememberDesignWorkspace(cwd, 'task-1', payload)
  assert.equal(JSON.parse(readFileSync(join(cwd, '.monkeyai/design/sessions/task-1.json'), 'utf8')).canvasId, state.canvasId)
  for (const profile of ['implementation', 'default', 'implementation']) {
    const restored = existingDesignWorkspace(cwd, 'task-1', { ...selection, profile })!
    assert.equal(restored.canvasId, state.canvasId)
    assert.equal(restored.profile, profile)
    ensureImplementationContext(cwd, restored)
    assert.equal(new CanvasStore().get(input).nodes[0]!.id, 'approved-image')
    assert.equal(readFileSync(join(cwd, state.localDesignPath, 'canvas.json'), 'utf8'), canvasBytes)
    assert.equal(readFileSync(contextPath, 'utf8'), contextBytes)
  }
  const handoff = readFileSync(join(cwd, state.localDesignPath, 'IMPLEMENTATION_CONTEXT.md'), 'utf8')
  assert.match(handoff, /canvas_get_document/)
  assert.match(handoff, /do not invent approval/)
  assert.match(handoff, /not current coding workflow gates/)
  assert.ok(handoff.split(String.fromCharCode(10)).length > 5)
})

test('existing workspaces reject references belonging to another task or outside the design root', async t => {
  const cwd = mkdtempSync(join(tmpdir(), 'expert-canvas-owner-'))
  t.after(() => rmSync(cwd, { recursive: true, force: true }))
  const state = await initializeDesignTask(cwd, 'owner', selection)
  const payload = { ...selection, canvasId: state.canvasId, localDesignPath: state.localDesignPath }
  assert.throws(() => existingDesignWorkspace(cwd, 'other', payload), /design_workspace_owner_mismatch/)
  assert.throws(() => existingDesignWorkspace(cwd, 'owner', { ...payload, localDesignPath: '../outside' }), /invalid_design_workspace/)
  assert.throws(() => existingDesignWorkspace(cwd, '../owner', selection), /invalid_session_id/)
  assert.equal(existingDesignWorkspace(cwd, 'missing', selection), undefined)
})
