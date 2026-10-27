import assert from 'node:assert/strict'
import test from 'node:test'
import { mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import sharp from 'sharp'
import type { DesignSessions } from '../sessions.ts'
import { CanvasStore } from './store.ts'
import { DesignCanvasService } from './service.ts'

const reason = (expected: string) => (error: { data?: { reason?: string } }) => error.data?.reason === expected

test('local project imports validate media bytes and prepare assets without editing the project', async t => {
  const workspace = mkdtempSync(join(tmpdir(), 'project-local-source-'))
  t.after(() => rmSync(workspace, { recursive: true, force: true }))
  const sessions = { context: async () => ({ cwd: workspace, payload: { canvasId: 'canvas', designType: 'video' } }) } as unknown as DesignSessions
  const canvases = new CanvasStore()
  canvases.create(workspace, { id: 'canvas', title: 'Local media' })
  const canvas = new DesignCanvasService(sessions, canvases)
  const project = (await canvas.createMediaProject('s', { projectKind: 'video', x: 0, y: 0 })).node
  const before = (await canvas.get('s')).document
  const image = await sharp({ create: { width: 2, height: 2, channels: 4, background: '#abc' } }).png().toBuffer()
  for (const [kind, mime, bytes, folder] of [
    ['image', 'image/png', image, 'images'],
    ['video', 'video/mp4', Buffer.from('0000ftypisomdata'), 'videos'],
    ['audio', 'audio/wav', Buffer.from('RIFF0000WAVEdata'), 'audio'],
  ] as const) {
    const result = await canvas.importProjectSource('s', { nodeId: project.id, kind, name: '本地素材', dataUrl: `data:${mime};base64,${bytes.toString('base64')}` })
    assert.ok(result.source.startsWith(`assets/${folder}/`))
    assert.deepEqual(readFileSync(join(workspace, '.monkeyai/design/canvas', result.source)), bytes)
  }
  const vector = Buffer.from('<svg xmlns="http://www.w3.org/2000/svg" width="32" height="32"><circle cx="16" cy="16" r="14" fill="#123456"/></svg>')
  const svgImport = await canvas.importProjectSource('s', { nodeId: project.id, kind: 'image', name: '矢量图形', dataUrl: `data:image/svg+xml;base64,${vector.toString('base64')}` })
  assert.ok(svgImport.source.startsWith('assets/images/'))
  assert.deepEqual(readFileSync(join(workspace, '.monkeyai/design/canvas', svgImport.source)), vector)
  for (const [kind, dataUrl] of [
    ['image', 'data:image/png;base64,AQID'],
    ['video', 'data:video/mp4;base64,AQID'],
    ['audio', `data:image/png;base64,${image.toString('base64')}`],
  ] as const) await assert.rejects(canvas.importProjectSource('s', { nodeId: project.id, kind, name: 'invalid', dataUrl }), reason('invalid_canvas_media_clip'))
  // 图形素材会以 image/svg+xml 下发，脚本、事件属性和外部引用都要挡在门外。
  for (const svg of [
    '<svg xmlns="http://www.w3.org/2000/svg"><script>alert(1)</script></svg>',
    '<svg xmlns="http://www.w3.org/2000/svg" onload="alert(1)"><rect width="4" height="4"/></svg>',
    '<svg xmlns="http://www.w3.org/2000/svg"><image href="https://evil.example/a.png"/></svg>',
    '<svg xmlns="http://www.w3.org/2000/svg"><use href="#x"/></svg>',
    '<!DOCTYPE svg [<!ENTITY x SYSTEM "file:///etc/passwd">]><svg xmlns="http://www.w3.org/2000/svg"><text>&x;</text></svg>',
    '<?xml version="1.0"?><!DOCTYPE svg PUBLIC "-//W3C//DTD SVG 1.1//EN" "http://www.w3.org/Graphics/SVG/1.1/DTD/svg11.dtd"><svg xmlns="http://www.w3.org/2000/svg"/>',
    '<div><svg xmlns="http://www.w3.org/2000/svg"/></div>',
    '<svg xmlns="http://www.w3.org/2000/svg"><foreignObject><body xmlns="http://www.w3.org/1999/xhtml"><script>alert(1)</script></body></foreignObject></svg>',
    '<svg xmlns="http://www.w3.org/2000/svg"><a xlink:href="javascript:alert(1)"><rect width="4" height="4"/></a></svg>',
    'not svg at all',
  ]) await assert.rejects(canvas.importProjectSource('s', { nodeId: project.id, kind: 'image', name: 'unsafe', dataUrl: `data:image/svg+xml;base64,${Buffer.from(svg).toString('base64')}` }), reason('invalid_canvas_media_clip'))
  await assert.rejects(canvas.importProjectSource('s', { nodeId: project.id, kind: 'image', name: 'large', dataUrl: 'x'.repeat(14 * 1024 * 1024 + 1) }), reason('invalid_canvas_media_clip'))
  assert.deepEqual((await canvas.get('s')).document, before)
})

test('workspace project sources are copied without creating canvas nodes or saving draft tracks', async t => {
  const workspace = mkdtempSync(join(tmpdir(), 'project-sources-'))
  t.after(() => rmSync(workspace, { recursive: true, force: true }))
  const sessions = { context: async () => ({ cwd: workspace, payload: { canvasId: 'canvas', designType: 'video' } }) } as unknown as DesignSessions
  const canvases = new CanvasStore()
  canvases.create(workspace, { id: 'canvas', title: 'Project sources' })
  const canvas = new DesignCanvasService(sessions, canvases)
  const project = (await canvas.createMediaProject('s', { projectKind: 'video', x: 0, y: 0 })).node
  const before = (await canvas.get('s')).document
  for (const [kind, name, folder] of [['image', 'frame.png', 'images'], ['video', 'clip.mp4', 'videos'], ['audio', 'music.wav', 'audio']] as const) {
    const bytes = Buffer.from(`original ${kind} bytes`)
    writeFileSync(join(workspace, name), bytes)
    const imported = await canvas.importProjectSource('s', { nodeId: project.id, kind, sourcePath: name })
    assert.ok(imported.source.startsWith(`assets/${folder}/`))
    assert.deepEqual(readFileSync(join(workspace, '.monkeyai/design/canvas', imported.source)), bytes)
  }
  assert.deepEqual((await canvas.get('s')).document, before)
  const audioProject = (await canvas.createMediaProject('s', { projectKind: 'audio', x: 0, y: 0 })).node
  await assert.rejects(canvas.importProjectSource('s', { nodeId: audioProject.id, kind: 'image', sourcePath: 'frame.png' }), reason('invalid_canvas_media_project_target'))
  canvases.apply({ workspace, canvasId: 'canvas' }, { type: 'node.update', nodeId: project.id, patch: { type: 'media-project', locked: true } })
  await assert.rejects(canvas.importProjectSource('s', { nodeId: project.id, kind: 'audio', sourcePath: 'music.wav' }), reason('invalid_canvas_media_project_target'))
})

test('workspace project source imports reject traversal, symlink escapes, wrong extensions and busy targets', async t => {
  const workspace = mkdtempSync(join(tmpdir(), 'project-source-boundary-'))
  const outside = mkdtempSync(join(tmpdir(), 'project-source-outside-'))
  t.after(() => { rmSync(workspace, { recursive: true, force: true }); rmSync(outside, { recursive: true, force: true }) })
  const sessions = { context: async () => ({ cwd: workspace, payload: { canvasId: 'canvas', designType: 'video' } }) } as unknown as DesignSessions
  const canvases = new CanvasStore()
  canvases.create(workspace, { id: 'canvas', title: 'Project boundary' })
  const canvas = new DesignCanvasService(sessions, canvases)
  const project = (await canvas.createMediaProject('s', { projectKind: 'video', x: 0, y: 0 })).node
  writeFileSync(join(workspace, 'clip.mp4'), 'media')
  writeFileSync(join(workspace, 'notes.txt'), 'not media')
  writeFileSync(join(outside, 'secret.mp4'), 'private')
  symlinkSync(join(outside, 'secret.mp4'), join(workspace, 'link.mp4'))
  symlinkSync(outside, join(workspace, 'linked-directory'))
  for (const sourcePath of [join(outside, 'secret.mp4'), '../escape.mp4', 'link.mp4', 'linked-directory/secret.mp4', 'notes.txt']) {
    await assert.rejects(canvas.importProjectSource('s', { nodeId: project.id, kind: 'video', sourcePath }), reason('invalid_canvas_video_source'))
  }
  await canvas.activity.run('s', [project.id], 'generating', async () => {
    await assert.rejects(canvas.importProjectSource('s', { nodeId: project.id, kind: 'video', sourcePath: 'clip.mp4' }), /canvas_node_busy/)
  })
})

test('project video subtitles survive saving and reopening, with validation at the boundary', async t => {
  const workspace = mkdtempSync(join(tmpdir(), 'project-subtitles-'))
  t.after(() => rmSync(workspace, { recursive: true, force: true }))
  const sessions = { context: async () => ({ cwd: workspace, payload: { canvasId: 'canvas', designType: 'video' } }) } as unknown as DesignSessions
  const store = new CanvasStore()
  store.create(workspace, { id: 'canvas', title: 'Subtitles' })
  const canvas = new DesignCanvasService(sessions, store)
  const project = (await canvas.createMediaProject('s', { projectKind: 'video', x: 0, y: 0 })).node
  const subtitles = [{ id: 's1', text: '周一的我', x: .5, y: .12, fontFamily: 'Arial', fontSize: 48, fontWeight: 600, color: '#ffffff', backgroundColor: '#000000', startMs: 500, endMs: 3_000 }]
  const clip = { id: 'clip', kind: 'video' as const, source: 'assets/videos/a.mp4', startMs: 2_000, durationMs: 4_000, sourceStartMs: 1_000, sourceEndMs: 5_000, subtitles }
  const patch = (item: unknown) => ({ type: 'media-project' as const, durationMs: 6_000, tracks: [{ id: 'v', kind: 'video' as const, name: '视频', clips: [item] }] })
  await canvas.apply('s', { type: 'node.update', nodeId: project.id, patch: patch(clip) as never })
  const saved = (await new DesignCanvasService(sessions, new CanvasStore()).get('s')).document.nodes.find(node => node.id === project.id)
  assert.equal(saved?.type, 'media-project')
  if (saved?.type !== 'media-project') return
  const reopened = saved.tracks[0]!.clips[0]!
  assert.equal(reopened.kind, 'video')
  if (reopened.kind === 'video') assert.deepEqual(reopened.subtitles, subtitles)
  for (const invalid of [{ ...clip, subtitles: [{ ...subtitles[0], x: 2 }] }, { ...clip, subtitles: [{ ...subtitles[0], endMs: 100 }] }, { ...clip, subtitles: [{ ...subtitles[0], extra: true }] }, { ...clip, kind: 'image', source: 'assets/images/a.png' }]) {
    await assert.rejects(canvas.apply('s', { type: 'node.update', nodeId: project.id, patch: patch(invalid) as never }))
  }
})

test('project clips persist effects and transitions while rejecting malformed ones', async t => {
  const workspace = mkdtempSync(join(tmpdir(), 'project-effects-'))
  t.after(() => rmSync(workspace, { recursive: true, force: true }))
  const sessions = { context: async () => ({ cwd: workspace, payload: { canvasId: 'canvas', designType: 'video' } }) } as unknown as DesignSessions
  const canvases = new CanvasStore()
  canvases.create(workspace, { id: 'canvas', title: 'Effects' })
  const canvas = new DesignCanvasService(sessions, canvases)
  const project = (await canvas.createMediaProject('s', { projectKind: 'video', x: 0, y: 0 })).node
  const clip = { id: 'clip-1', kind: 'image' as const, source: 'assets/images/a.png', title: '画面', startMs: 0, durationMs: 3_000 }
  const tracks = [{ id: 'video-1', kind: 'video' as const, name: '视频轨道', clips: [clip] }]
  const effects = [{ kind: 'brightness' as const, intensity: 0, enabled: false, params: { value: -25 } }, { kind: 'motion-blur' as const, intensity: 1, params: { angle: 45, distance: 30 } }, { kind: 'shadow' as const, intensity: 0.25 }]
  const transition = { kind: 'cross-dissolve' as const, durationMs: 600 }
  await canvas.apply('s', { type: 'node.update', nodeId: project.id, patch: { type: 'media-project', durationMs: 3_000, tracks: [{ ...tracks[0]!, clips: [{ ...clip, effects, transition }] }] } })
  const reopened = new DesignCanvasService(sessions, new CanvasStore())
  const node = (await reopened.get('s')).document.nodes.find(candidate => candidate.id === project.id)
  assert.equal(node?.type, 'media-project')
  const saved = node as unknown as { tracks: Array<{ clips: Array<Record<string, unknown>> }> }
  assert.deepEqual(saved.tracks[0]!.clips[0]!.effects, effects, '重开后保留效果参数、禁用状态及零强度')
  assert.deepEqual(saved.tracks[0]!.clips[0]!.transition, transition, '转场原样保存')
  const invalid: Array<[string, unknown]> = [
    ['未知效果', [{ kind: 'sparkle', intensity: 0.5 }]],
    ['重复效果', [{ kind: 'warm', intensity: 0.5 }, { kind: 'warm', intensity: 0.2 }]],
    ['强度越界', [{ kind: 'warm', intensity: 1.5 }]],
    ['强度为负', [{ kind: 'warm', intensity: -0.1 }]],
    ['效果缺字段', [{ kind: 'warm' }]],
    ['多余字段', [{ kind: 'warm', intensity: 0.5, extra: 1 }]],
    ['效果不是数组', { kind: 'warm' }],
  ]
  for (const [label, value] of invalid) {
    await assert.rejects(canvas.apply('s', { type: 'node.update', nodeId: project.id, patch: { type: 'media-project', durationMs: 3_000, tracks: [{ ...tracks[0]!, clips: [{ ...clip, effects: value }] }] } }), reason('invalid_canvas_media_clips'), label)
  }
  for (const [label, value] of [['未知转场', { kind: 'spin', durationMs: 600 }], ['转场过长', { kind: 'wipe', durationMs: 20_000 }], ['转场时长为零', { kind: 'wipe', durationMs: 0 }], ['转场不是对象', 'wipe']] as Array<[string, unknown]>) {
    await assert.rejects(canvas.apply('s', { type: 'node.update', nodeId: project.id, patch: { type: 'media-project', durationMs: 3_000, tracks: [{ ...tracks[0]!, clips: [{ ...clip, transition: value }] }] } }), reason('invalid_canvas_media_clips'), label)
  }
})
