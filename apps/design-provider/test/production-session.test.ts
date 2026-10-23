import assert from 'node:assert/strict'
import test from 'node:test'
import { readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import type { CanvasDocument, CanvasProduction, ImageCanvasNode, TextCanvasNode } from '@monkeyai/protocol'
import { PNG_DATA_URL, startDesign } from './harness.ts'

test('empty canvas Media MCP corrects a future target and imports once with nullable placement', async t => {
  const png = Buffer.from(PNG_DATA_URL.split(',')[1]!, 'base64')
  let submissions = 0, uploads = 0
  const f = await startDesign(t, { fetch: async (input, init) => {
    const path = new URL(String(input)).pathname
    if (path.endsWith('/inputs')) { uploads++; return Response.json({ file_id: 'reference' }) }
    if (path.endsWith('/edits')) {
      submissions++
      const body = JSON.parse(String(init?.body))
      assert.deepEqual({ quality: body.quality, aspect_ratio: body.aspect_ratio, count: body.count }, { quality: '4K', aspect_ratio: '4:3', count: 1 })
      return Response.json({ id: 'sprite-sheet-task', status: 'succeeded', outputs: [{ url: '/v1/result.png', mime_type: 'image/png' }] })
    }
    if (path === '/v1/result.png') return new Response(png, { headers: { 'content-type': 'image/png' } })
    throw new Error(`unexpected_media_request:${path}`)
  } })
  const client = f.client('empty-canvas-media')
  await client.init()
  const sessionId = await client.newSession({ capabilities: { design: { templateRef: null, designSystemRef: null, mediaModelId: 'image-model' } } })
  const task = f.created(sessionId)!.resource_config.rules.find(rule => rule.path.endsWith('/DESIGN_TASK.md'))!
  const instructions = readFileSync(task.path, 'utf8')
  assert.match(instructions, /empty canvas.*omit `anchor_node_id` or pass null/)
  assert.match(instructions, /Omit `placement_node_id` or pass null/)
  assert.match(instructions, /reuse an already generated source_path.*never regenerate/)
  writeFileSync(join(f.workspace, 'reference.png'), png)
  const input = { source_path: 'reference.png', prompt: '12 square frames in a 4-column 3-row grid', parameters: { quality: '4K', aspect_ratio: '4:3', count: 1 } }
  const blocked = await f.agentTool<{ reason: string; submitted: boolean; guidance: string }>(sessionId, 'monkeyai-media', 'media_edit_image', { ...input, anchor_node_id: 'new-monkey-patrol' })
  assert.equal(blocked.isError, true)
  assert.equal(blocked.result!.reason, 'target_not_found')
  assert.equal(blocked.result!.submitted, false)
  assert.match(blocked.result!.guidance, /省略或传 null/)
  assert.equal(submissions, 0)
  assert.equal(uploads, 0)
  const generated = await f.agentTool<{ source_path: string }>(sessionId, 'monkeyai-media', 'media_edit_image', { ...input, anchor_node_id: null })
  assert.notEqual(generated.isError, true, generated.text)
  assert.equal(submissions, 1)
  assert.equal(uploads, 1)
  const badPlacement = await f.agentTool(sessionId, 'monkeyai-canvas', 'canvas_create_image', { source_path: generated.result!.source_path, anchor_node_id: null, placement_node_id: '' })
  assert.equal(badPlacement.isError, true)
  assert.match(badPlacement.text!, /不要重新生图/)
  const imported = await f.agentTool<{ node: ImageCanvasNode }>(sessionId, 'monkeyai-canvas', 'canvas_create_image', { source_path: generated.result!.source_path, anchor_node_id: null, placement_node_id: null })
  assert.notEqual(imported.isError, true, imported.text)
  assert.equal(imported.result!.node.type, 'image')
  assert.equal((await f.ui<{ document: CanvasDocument }>('canvas_get', { sessionId })).document.nodes.length, 1)
  assert.equal(submissions, 1, '导入修正必须复用成功图片，不增加付费请求')
})

test('UI duration confirmation reaches the real MCP route and persists a missing legacy target', async t => {
  const f = await startDesign(t)
  const client = f.client('production-duration')
  await client.init()
  const sessionId = await client.newSession({ capabilities: { design: { designType: 'video', designTypeSource: 'user', templateRef: null, designSystemRef: null, mediaModelId: null } } })
  const created = await f.agentTool<{ node: TextCanvasNode }>(sessionId, 'monkeyai-canvas', 'canvas_create_text', { x: 0, y: 0, content: '猫咪发现丢失的鱼。' })
  assert.equal(created.isError, undefined, created.text)
  const initialized = await f.ui<{ root_id: string; production: CanvasProduction }>('canvas_production', { sessionId, root_id: created.result!.node.id, action: 'create_storyboards', operation_id: 'duration-operation', expected_source_content: created.result!.node.content })
  const rootId = initialized.root_id
  const repair = await f.agentTool(sessionId, 'monkeyai-canvas', 'canvas_production', { root_id: rootId, action: 'repair_video_strategy', expected_revision: initialized.production.revision })
  assert.equal(repair.isError, true, '退役的生成策略编排不能通过真实MCP执行')
  assert.match(repair.text ?? '', /invalid_tool_input|invalid_production_action|Invalid arguments/)
  const updated = await f.ui<{ production: CanvasProduction; document: CanvasDocument }>('canvas_production', { sessionId, root_id: rootId, action: 'set_duration', expected_revision: initialized.production.revision, target_duration_ms: 5000 })
  assert.equal(updated.production.targetDurationMs, 5000)
  const legacy = structuredClone(updated.production)
  delete legacy.targetDurationMs
  await f.ui('canvas_apply', { sessionId, operation: { type: 'node.update', nodeId: rootId, patch: { type: 'text', production: legacy } } })
  const confirmed = await f.ui<{ production: CanvasProduction }>('canvas_production', { sessionId, root_id: rootId, action: 'set_duration', expected_revision: legacy.revision, target_duration_ms: 6000 })
  assert.equal(confirmed.production.targetDurationMs, 6000)
  const read = await f.agentTool<{ production: CanvasProduction }>(sessionId, 'monkeyai-canvas', 'canvas_production', { root_id: rootId, action: 'read' })
  assert.equal(read.isError, undefined, read.text)
  assert.equal(read.result!.production.targetDurationMs, 6000)
})

test('direct Media MCP rejects a nonexistent future target without relying on production ownership', async t => {
  const f = await startDesign(t), client = f.client('production-media-guard')
  await client.init()
  const sessionId = await client.newSession({ capabilities: { design: { designType: 'video', designTypeSource: 'user', templateRef: null, designSystemRef: null, mediaModelId: null } } })
  const created = await f.agentTool<{ node: TextCanvasNode }>(sessionId, 'monkeyai-canvas', 'canvas_create_text', { x: 0, y: 0, content: '逐段制作' })
  assert.equal(created.isError, undefined, created.text)
  const rootId = created.result!.node.id
  const production: CanvasProduction = { version: 2, id: 'legacy-video', source: { nodeId: rootId, content: created.result!.node.content }, revision: 0, kind: 'video', sealed: false, jobs: [
    { id: 'script', nodeId: rootId, kind: 'script', title: '剧本', status: 'completed', dependsOn: [], inputContent: created.result!.node.content },
  ] }
  production.jobs.push({ id: 'future-frame', nodeId: 'future-image', kind: 'image', imageRole: 'keyframe', title: '未来首帧', status: 'pending', dependsOn: [], media: { kind: 'image', model: 'image-model', prompt: '不能提前生成', parameters: { quality: '1K', aspect_ratio: '4:3', count: 1 } } })
  await f.ui('canvas_apply', { sessionId, operation: { type: 'node.update', nodeId: rootId, patch: { type: 'text', production } } })
  const blocked = await f.agentTool(sessionId, 'monkeyai-media', 'media_generate_image', { anchor_node_id: 'future-image', prompt: '直接批量生成未来首帧' })
  assert.equal(blocked.isError, true)
  assert.ok(blocked.text)
  assert.match(blocked.text, /canvas_generation_target_changed/)
  assert.doesNotMatch(blocked.text, /storyboard_media_requires_production|production_managed_target_use_run/)
})

test('Agent creates an independent storyboard operation, prepares native questions, and only the trusted UI route saves actual answers', async t => {
  const f = await startDesign(t)
  const client = f.client('production-native')
  await client.init()
  const sessionId = await client.newSession({ capabilities: { design: { designType: 'video', designTypeSource: 'user', templateRef: null, designSystemRef: null, mediaModelId: null } } })
  const created = await f.agentTool<{ node: TextCanvasNode }>(sessionId, 'monkeyai-canvas', 'canvas_create_text', { x: 0, y: 0, content: '猫咪找到鱼' })
  const initialized = await f.agentTool<{ root_id: string; production: CanvasProduction }>(sessionId, 'monkeyai-canvas', 'canvas_production', { root_id: created.result!.node.id, action: 'create_storyboards', operation_id: 'native-confirmation-operation', expected_source_content: created.result!.node.content })
  assert.equal(initialized.isError, undefined, initialized.text)
  const rootId = initialized.result!.root_id
  assert.equal(initialized.result!.production.targetDurationMs, undefined)
  const recommended = await f.agentTool<{ production: CanvasProduction }>(sessionId, 'monkeyai-canvas', 'canvas_production', { root_id: rootId, action: 'recommend_duration', expected_revision: initialized.result!.production.revision, expected_source_content: created.result!.node.content, timing: { events: [{ kind: 'action', startMs: 0, endMs: 4000, description: '猫咪寻找并发现鱼', basis: '文本估计：完整观察和发现反应，不是实测' }] }, recommended_duration_ms: 6000, notes: '初估6秒，完整剧本保存后再按正文复核。' })
  assert.equal(recommended.isError, undefined, recommended.text)
  assert.equal(recommended.result!.production.targetDurationMs, undefined)
  const provisional = await f.agentTool(sessionId, 'monkeyai-canvas', 'canvas_production', { root_id: rootId, action: 'prepare_confirmation', confirmation_kind: 'duration', expected_revision: recommended.result!.production.revision })
  assert.equal(provisional.isError, true, '来源初估不能直接签发片长问题')
  assert.match(provisional.text ?? '', /production_duration_script_required/)
  const content = '# 剧本\n猫咪寻找丢失的鱼，发现后停下观察。'
  const written = await f.agentTool<{ production: CanvasProduction }>(sessionId, 'monkeyai-canvas', 'canvas_production', { root_id: rootId, action: 'write', job_id: 'script', expected_revision: recommended.result!.production.revision, expected_source_content: created.result!.node.content, content })
  assert.equal(written.isError, undefined, written.text)
  const finalEstimate = await f.agentTool<{ production: CanvasProduction }>(sessionId, 'monkeyai-canvas', 'canvas_production', { root_id: rootId, action: 'recommend_duration', expected_revision: written.result!.production.revision, expected_source_content: content, timing: { events: [{ kind: 'action', startMs: 0, endMs: 4000, description: '寻找、发现并停下观察', basis: '按完整剧本文本估计，不是实测' }] }, recommended_duration_ms: 6000, notes: '完整剧本估时，初估不冒充用户目标。' })
  assert.equal(finalEstimate.isError, undefined, finalEstimate.text)
  const scriptReview = await f.agentTool<{ production: CanvasProduction }>(sessionId, 'monkeyai-canvas', 'canvas_production', { root_id: rootId, action: 'prepare_confirmation', confirmation_kind: 'script_review', expected_revision: finalEstimate.result!.production.revision })
  assert.equal(scriptReview.isError, undefined, scriptReview.text)
  const review = scriptReview.result!.production.confirmation!
  assert.equal(review.kind, 'script_review')
  const adopted = await f.ui<{ production: CanvasProduction }>('canvas_production', { sessionId, root_id: rootId, action: 'answer_confirmation', confirmation_id: review.id, expected_revision: review.revision, answers: review.questions.map(q => ({ header: q.header, question: q.question, selected: [q.options[0]!.label] })) })
  assert.equal(adopted.production.jobs.find(job => job.id === 'script')!.adoptedContent, content)
  const prepared = await f.agentTool<{ production: CanvasProduction; next_action: { tool: string; arguments: unknown } }>(sessionId, 'monkeyai-canvas', 'canvas_production', { root_id: rootId, action: 'prepare_confirmation', confirmation_kind: 'duration', expected_revision: adopted.production.revision })
  assert.equal(prepared.isError, undefined, prepared.text)
  assert.equal(prepared.result!.next_action.tool, 'AskUserQuestion')
  const pending = prepared.result!.production.confirmation!
  const answers = pending.questions.map(q => ({ header: q.header, question: q.question, selected: ['1分30秒'], custom: true }))
  const spoofed = await f.agentTool(sessionId, 'monkeyai-canvas', 'canvas_production', { root_id: rootId, action: 'answer_confirmation', confirmation_id: pending.id, expected_revision: pending.revision, answers })
  assert.equal(spoofed.isError, true)
  const saved = await f.ui<{ production: CanvasProduction }>('canvas_production', { sessionId, root_id: rootId, action: 'answer_confirmation', confirmation_id: pending.id, expected_revision: pending.revision, answers })
  assert.equal(saved.production.targetDurationMs, 90000)
  assert.equal(saved.production.confirmation, undefined)
})
