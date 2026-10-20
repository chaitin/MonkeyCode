import assert from 'node:assert/strict'
import test from 'node:test'
import type { CanvasDocument, TextCanvasNode } from '@monkeyai/protocol'
import type { MediaService } from './media-service.ts'
import { requireStoryboardProduction } from './production-guard.ts'
import { mediaTools } from './tools.ts'

const script: TextCanvasNode = { id: 'script', type: 'text', textRole: 'script', content: '剧本', x: 0, y: 0, width: 300, height: 200, zIndex: 0, fontFamily: 'Arial', fontSize: 14, fontWeight: 400, color: '#111111', textAlign: 'left', lineHeight: 1.6, letterSpacing: 0 }
const document: CanvasDocument = { schemaVersion: 1, id: 'canvas', title: '分镜', createdAt: 1, updatedAt: 1, nodes: [script, { ...script, id: 'shot', textRole: 'storyboard', sourceNodeId: 'script' }] }

test('legacy storyboards and managed productions require the sequential production path without altering the canvas', () => {
  const before = structuredClone(document)
  assert.throws(() => requireStoryboardProduction(document), /storyboard_media_requires_production:.*script/)
  assert.deepEqual(document, before)
  const managed = { ...document, nodes: [{ ...script, production: { version: 1 as const, revision: 0, stage: 'script' as const, sealed: true, jobs: [] } }] }
  assert.throws(() => requireStoryboardProduction(managed), /storyboard_media_requires_production/)
  assert.doesNotThrow(() => requireStoryboardProduction({ ...document, nodes: [script] }))
})

for (const tool of ['media_generate_image', 'media_generate_video', 'media_edit_image', 'media_generate_user_prompt']) test(`${tool} cannot bypass user review by omitting or supplying an anchor`, async () => {
  let submissions = 0
  const media = { withSignal: () => ({ generate: async () => { submissions++; return {} }, generateVideo: async () => { submissions++; return {} }, edit: async () => { submissions++; return {} } }) } as unknown as MediaService
  const handle = mediaTools({ media, session: () => 's', beforeGenerate: async (_sessionId, _tool, args) => requireStoryboardProduction(document, args), userPrompt: async () => '不可绕过', canvasTarget: async (_session, _node, _kind, work) => work() })
  for (const anchor_node_id of [undefined, 'target']) {
    const result = await handle(tool, { prompt: '重做', mode: 'text_to_video', ...(anchor_node_id ? { anchor_node_id } : {}) }, { headers: {}, signal: new AbortController().signal, progress: async () => {} })
    assert.equal(result.isError, true)
    assert.match(JSON.stringify(result), /storyboard_media_requires_production/)
  }
  assert.equal(submissions, 0, '必须在付费网关调用前拒绝')
})

const logo = { id: 'independent-logo', type: 'image' as const, source: 'assets/images/logo.png', x: 600, y: 0, width: 300, height: 300, zIndex: 2 }
const mediaPath = (source: string) => `.monkeyai/design/${document.id}/${source}`

for (const tool of ['media_generate_image', 'media_generate_video', 'media_edit_image', 'media_generate_user_prompt']) test(`${tool} can target an unrelated independent container on a storyboard canvas`, async () => {
  const target = tool === 'media_generate_video' ? { ...logo, type: 'video' as const, source: 'assets/videos/clip.mp4' } : logo
  const withLogo = { ...document, nodes: [...document.nodes, target] }
  let submissions = 0
  const generate = async () => { submissions++; return { source_path: 'result.png' } }
  const media = { withSignal: () => ({ generate, generateVideo: generate, edit: generate }) } as unknown as MediaService
  const handle = mediaTools({ media, session: () => 's', beforeGenerate: async (_sessionId, _tool, args) => requireStoryboardProduction(withLogo, args), userPrompt: async () => '独立Logo', canvasTarget: async (_sessionId, nodeId, kind, work) => { assert.equal(nodeId, target.id); assert.equal(kind, target.type); return work() } })
  const args = { anchor_node_id: target.id, ...(tool === 'media_generate_user_prompt' ? {} : { prompt: '独立素材' }), ...(tool === 'media_edit_image' ? { source_path: mediaPath(logo.source) } : {}), ...(tool === 'media_generate_video' ? { mode: 'text_to_video', references: [], parameters: { duration_seconds: 4 } } : {}) }
  const result = await handle(tool, args, { headers: {}, signal: new AbortController().signal, progress: async () => {} })
  assert.notEqual(result.isError, true)
  assert.equal(submissions, 1)
  assert.doesNotThrow(() => requireStoryboardProduction(withLogo, { source_path: mediaPath(target.source) }), '已知独立素材不要求额外目标')
})

test('managed targets and references stay protected even when an independent anchor is supplied', () => {
  const frame = { ...logo, id: 'frame-node', source: 'assets/images/frame.png' }
  const reference = { ...logo, id: 'reference-node', source: 'assets/images/reference.png' }
  const managed: CanvasDocument = { ...document, nodes: [{ ...script, production: { version: 1, revision: 0, stage: 'film', sealed: true, jobs: [{ id: 'frame', nodeId: frame.id, title: '分镜首帧', kind: 'image', status: 'completed', dependsOn: [], media: { kind: 'image', prompt: '分镜首帧', model: 'image', reference: { nodeId: reference.id }, parameters: { quality: '1K', aspect_ratio: '1:1', count: 1 } } }] } }, frame, reference, logo] }
  for (const args of [
    { anchor_node_id: frame.id }, { source_path: mediaPath(frame.source) }, { anchor_node_id: reference.id },
    { anchor_node_id: logo.id, source_path: mediaPath(frame.source) },
    { anchor_node_id: logo.id, source_path: `./${mediaPath(frame.source)}` },
    { anchor_node_id: logo.id, references: [{ role: 'first_frame', source_path: mediaPath(reference.source) }] },
    { anchor_node_id: logo.id, references: [{ role: 'first_frame', source_path: `./${mediaPath(reference.source)}` }] },
  ]) assert.throws(() => requireStoryboardProduction(managed, args), /storyboard_media_requires_production/)
  assert.doesNotThrow(() => requireStoryboardProduction(managed, { anchor_node_id: logo.id }))
  assert.throws(() => requireStoryboardProduction(managed), /storyboard_media_requires_production/, '省略目标仍不能绕过制作流程')
})

test('archived revision nodes and their frame references cannot become standalone paid generation targets', () => {
  const old = { ...logo, id: 'old-video', type: 'video' as const, source: 'assets/videos/old.mp4' }, frame = { ...logo, id: 'old-first' }
  const managed: CanvasDocument = { ...document, nodes: [{ ...script, production: { version: 1, revision: 1, stage: 'film', sealed: false, jobs: [], revisions: [{ baseJobs: [{ id: 'video', nodeId: old.id, kind: 'video', media: { kind: 'video', references: [{ nodeId: frame.id, role: 'first_frame' }] } }] } as any] } }, old, frame, logo] }
  for (const args of [{ anchor_node_id: old.id }, { anchor_node_id: frame.id }, { source_path: mediaPath(old.source) }, { anchor_node_id: logo.id, references: [{ role: 'reference_video', source_path: mediaPath(old.source) }] }]) assert.throws(() => requireStoryboardProduction(managed, args), /storyboard_media_requires_production/)
  assert.doesNotThrow(() => requireStoryboardProduction(managed, { anchor_node_id: logo.id }))
})

test('legacy storyboard group media is protected while independent media outside the group remains available', () => {
  const group = { id: 'story-group', type: 'group' as const, x: 0, y: 0, width: 300, height: 200, zIndex: 0 }
  const frame = { ...logo, id: 'legacy-frame', groupId: group.id }
  const legacy = { ...document, nodes: [script, { ...document.nodes[1]!, groupId: group.id }, group, frame, logo] }
  assert.throws(() => requireStoryboardProduction(legacy, { anchor_node_id: frame.id }), /storyboard_media_requires_production/)
  assert.doesNotThrow(() => requireStoryboardProduction(legacy, { anchor_node_id: logo.id }))
})

test('read-only model queries and ordinary standalone generation remain available', async () => {
  let checks = 0, submissions = 0
  const media = { withSignal: () => ({ generate: async () => { submissions++; return { source_path: 'result.png' } }, getVideoModel: async () => ({ model: 'video-model' }) }) } as unknown as MediaService
  const handle = mediaTools({ media, session: () => 's', beforeGenerate: async () => { checks++; requireStoryboardProduction({ ...document, nodes: [] }) } })
  const context = { headers: {}, signal: new AbortController().signal, progress: async () => {} }
  assert.notEqual((await handle('media_get_video_model', {}, context)).isError, true)
  assert.equal(checks, 0)
  assert.notEqual((await handle('media_generate_image', { prompt: '独立图片' }, context)).isError, true)
  assert.equal(checks, 1)
  assert.equal(submissions, 1)
})
