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
  for (const [kind, dataUrl] of [
    ['image', 'data:image/svg+xml;base64,PHN2Zy8+'],
    ['image', 'data:image/png;base64,AQID'],
    ['video', 'data:video/mp4;base64,AQID'],
    ['audio', `data:image/png;base64,${image.toString('base64')}`],
  ] as const) await assert.rejects(canvas.importProjectSource('s', { nodeId: project.id, kind, name: 'invalid', dataUrl }), reason('invalid_canvas_media_clip'))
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
