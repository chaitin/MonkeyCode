import assert from 'node:assert/strict'
import test from 'node:test'
import type { CanvasDocument, TextCanvasNode } from '@monkeyai/protocol'
import type { MediaService } from './media-service.ts'
import { assertMediaTarget } from './production-guard.ts'
import { MEDIA_TOOLS, mediaTools } from './tools.ts'

const script: TextCanvasNode = { id: 'script', type: 'text', textRole: 'script', content: '剧本', x: 0, y: 0, width: 300, height: 200, zIndex: 0, fontFamily: 'Arial', fontSize: 14, fontWeight: 400, color: '#111111', textAlign: 'left', lineHeight: 1.6, letterSpacing: 0 }
const image = { id: 'frame', type: 'image' as const, source: 'assets/images/frame.png', x: 600, y: 0, width: 300, height: 300, zIndex: 2 }
const document: CanvasDocument = { schemaVersion: 1, id: 'canvas', title: '分镜', createdAt: 1, updatedAt: 1, nodes: [script, { ...script, id: 'shot', textRole: 'storyboard', sourceNodeId: script.id }, image] }
const context = () => ({ headers: {}, signal: new AbortController().signal, progress: async () => {} })

test('media descriptions do not route new generation back into the removed production flow', () => {
  for (const name of ['media_generate_image', 'media_generate_video', 'media_edit_image', 'media_generate_user_prompt']) {
    const tool = MEDIA_TOOLS.find(tool => tool.name === name)!
    assert.doesNotMatch(tool.description!, /分镜素材改用|canvas_production|逐段生成确认/)
  }
})

for (const tool of ['media_generate_image', 'media_generate_video', 'media_edit_image', 'media_generate_user_prompt']) {
  for (const anchored of [false, true]) test(`${tool} stays independent of storyboard records (anchor=${anchored})`, async () => {
    const target = tool === 'media_generate_video' ? { ...image, type: 'video' as const, source: 'assets/videos/frame.mp4' } : image
    const saved: CanvasDocument = { ...document, nodes: [...document.nodes.filter(node => node.id !== image.id), target,
      { ...script, id: 'operation', production: { version: 2, id: 'operation', source: { nodeId: script.id, content: script.content }, revision: 0, kind: 'video', sealed: false, jobs: [{ id: 'frame-job', nodeId: target.id, kind: target.type, title: '历史素材', status: 'pending', dependsOn: [] }] }, archivedProduction: { jobs: [{ nodeId: target.id }] } },
    ] }
    const before = structuredClone(saved)
    let submissions = 0, validations = 0
    const generate = async () => { submissions++; return { source_path: 'result.png' } }
    const media = { withSignal: () => ({ generate, generateVideo: generate, edit: generate }) } as unknown as MediaService
    const handle = mediaTools({ media, session: () => 's', userPrompt: async () => '用户明确的新请求', canvasTarget: async (_session, nodeId, kind, work) => {
      validations++
      assertMediaTarget(saved, nodeId, kind)
      return work()
    } })
    const args = {
      ...(anchored ? { anchor_node_id: target.id } : {}),
      ...(tool === 'media_generate_user_prompt' ? {} : { prompt: '用户明确的新请求' }),
      ...(tool === 'media_edit_image' ? { source_path: `.monkeyai/design/canvas/${image.source}` } : {}),
      ...(tool === 'media_generate_video' ? { mode: 'image_to_video', references: [{ role: 'first_frame', source_path: `.monkeyai/design/canvas/${image.source}` }], parameters: { duration_seconds: 4 } } : {}),
    }
    const result = await handle(tool, args, context())
    assert.notEqual(result.isError, true, JSON.stringify(result))
    assert.equal(submissions, 1)
    assert.equal(validations, Number(anchored))
    assert.deepEqual(saved, before, '独立生成不能改写历史任务、授权或产物')
  })
}

for (const [name, saved, nodeId, kind, reason] of [
  ['missing target', document, 'absent', 'image', 'canvas_generation_target_changed'],
  ['wrong target type', document, image.id, 'video', 'canvas_generation_target_changed'],
  ['text is context, not a media target', document, script.id, 'video', 'canvas_generation_target_changed'],
  ['locked target', { ...document, nodes: [{ ...image, locked: true }] }, image.id, 'image', 'canvas_generation_target_locked'],
  ['locked parent group', { ...document, nodes: [{ ...image, groupId: 'group' }, { id: 'group', type: 'group', x: 0, y: 0, width: 300, height: 300, zIndex: 0, locked: true }] }, image.id, 'image', 'canvas_generation_target_locked'],
] as const) test(`${name} is rejected before a paid submission`, async () => {
  let submissions = 0
  const media = { withSignal: () => ({ generate: async () => { submissions++; return {} }, generateVideo: async () => { submissions++; return {} } }) } as unknown as MediaService
  const handle = mediaTools({ media, session: () => 's', canvasTarget: async (_session, id, targetKind, work) => {
    assertMediaTarget(saved as CanvasDocument, id, targetKind)
    return work()
  } })
  const result = await handle(kind === 'video' ? 'media_generate_video' : 'media_generate_image', { anchor_node_id: nodeId, prompt: '请求' }, context())
  assert.equal(result.isError, true)
  assert.match(JSON.stringify(result), new RegExp(reason))
  assert.equal(submissions, 0)
})

test('read-only model queries and ordinary standalone generation remain available', async () => {
  let submissions = 0, validations = 0
  const media = { withSignal: () => ({ generate: async () => { submissions++; return { source_path: 'result.png' } }, getVideoModel: async () => ({ model: 'video-model' }) }) } as unknown as MediaService
  const handle = mediaTools({ media, session: () => 's', canvasTarget: async (_session, id, kind, work) => { validations++; assertMediaTarget(document, id, kind); return work() } })
  assert.notEqual((await handle('media_get_video_model', {}, context())).isError, true)
  assert.notEqual((await handle('media_generate_image', { prompt: '独立图片' }, context())).isError, true)
  assert.equal(validations, 0)
  assert.equal(submissions, 1)
})

test('output targets are optional and nullable, never future container names', () => {
  for (const tool of MEDIA_TOOLS.filter(tool => tool.name !== 'media_get_video_model')) {
    const anchor = tool.inputSchema.properties!.anchor_node_id as { type: string[]; minLength: number; description: string }
    assert.deepEqual(anchor.type, ['string', 'null'])
    assert.equal(anchor.minLength, 1)
    assert.ok(!tool.inputSchema.required?.includes('anchor_node_id'))
    assert.match(anchor.description, /空画布.*省略或传 null/)
    assert.match(anchor.description, /尚未创建/)
  }
})

for (const anchor of [undefined, null]) test(`local reference edit on an empty canvas accepts no output target (${anchor})`, async () => {
  let submissions = 0, validations = 0
  const media = { withSignal: () => ({ edit: async (session: string, args: Record<string, unknown>) => {
    assert.equal(session, 's')
    assert.equal(args.source_path, 'reference.png')
    submissions++
    return { source_path: 'result.png' }
  } }) } as unknown as MediaService
  const handle = mediaTools({ media, session: () => 's', canvasTarget: async (_session, id, kind, work) => {
    validations++
    assertMediaTarget({ ...document, nodes: [] }, id, kind)
    return work()
  } })
  const result = await handle('media_edit_image', { source_path: 'reference.png', prompt: '12 帧精灵图', ...(anchor === undefined ? {} : { anchor_node_id: anchor }) }, context())
  assert.notEqual(result.isError, true, JSON.stringify(result))
  assert.equal(submissions, 1)
  assert.equal(validations, 0)
})

for (const [anchor, targetReason] of [['new-monkey-patrol', 'target_not_found'], [script.id, 'target_type_mismatch'], ['', 'invalid_anchor']] as const) {
  test(`invalid output target ${JSON.stringify(anchor)} explains correction without submitting`, async () => {
    let submissions = 0
    const media = { withSignal: () => ({ edit: async () => { submissions++; return { source_path: 'result.png' } } }) } as unknown as MediaService
    const handle = mediaTools({ media, session: () => 's', canvasTarget: async (_session, id, kind, work) => { assertMediaTarget(document, id, kind); return work() } })
    const result = await handle('media_edit_image', { anchor_node_id: anchor, source_path: 'reference.png', prompt: '12 帧' }, context())
    assert.equal(result.isError, true)
    assert.equal(result.structuredContent!.submitted, false)
    assert.equal(result.structuredContent!.reason, targetReason)
    assert.match(String(result.structuredContent!.guidance), /省略或传 null/)
    assert.match(String(result.structuredContent!.guidance), /不得原样重试/)
    assert.equal(submissions, 0)
  })
}

test('locked target feedback forbids bypassing the target', async () => {
  const media = { withSignal: () => ({ edit: async () => { throw new Error('must not submit') } }) } as unknown as MediaService
  const handle = mediaTools({ media, session: () => 's', canvasTarget: async (_session, id, kind, work) => {
    assertMediaTarget({ ...document, nodes: [{ ...image, locked: true }] }, id, kind)
    return work()
  } })
  const result = await handle('media_edit_image', { anchor_node_id: image.id }, context())
  assert.equal(result.isError, true)
  assert.equal(result.structuredContent!.reason, 'target_locked')
  assert.equal(result.structuredContent!.submitted, false)
  assert.match(String(result.structuredContent!.guidance), /不要移除目标以绕过锁定/)
})

test('errors after media work starts never claim the request was not submitted', async () => {
  const media = { withSignal: () => ({ edit: async () => { throw new Error('invalid_canvas_anchor') } }) } as unknown as MediaService
  const handle = mediaTools({ media, session: () => 's' })
  const result = await handle('media_edit_image', { source_path: 'reference.png', prompt: '编辑' }, context())
  assert.equal(result.isError, true)
  assert.equal(result.structuredContent, undefined)
})
