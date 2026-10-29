import assert from 'node:assert/strict'
import test from 'node:test'
import { mkdtempSync, readFileSync, readdirSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { Client } from '@modelcontextprotocol/sdk/client/index.js'
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js'
import { startLoopbackMcp, UiMcpEndpoint } from '@monkeyai/capability-kit'
import { CANVAS_EXPORT_CHUNK_BYTES, CANVAS_UPLOAD_ID_HEADER, CANVAS_UPLOAD_OFFSET_HEADER, CAPABILITY_SESSION_HEADER, DESIGN_CANVAS_CHANGED, type CanvasMediaResponse, type CanvasMediaUploadFormat } from '@monkeyai/protocol'
import { CanvasStore } from './store.ts'
import { canvasMediaUpload } from './media-upload.ts'
import { DesignCanvasService } from './service.ts'
import type { DesignSessions } from '../sessions.ts'
import { UI_TOOLS, uiTools } from '../ui.ts'
import { designCatalogSource } from '../catalog/catalog.ts'
import { createFixtureResources } from '../../test/resource-fixtures.ts'

function fixture(t: test.TestContext) {
  const workspace = mkdtempSync(join(tmpdir(), 'canvas-media-import-'))
  t.after(() => rmSync(workspace, { recursive: true, force: true }))
  const store = new CanvasStore(), location = { workspace, canvasId: 'canvas' }
  store.create(workspace, { id: 'canvas', title: 'Import' })
  const sessions = { context: async () => ({ cwd: workspace, payload: { canvasId: 'canvas' } }) } as unknown as DesignSessions
  const canvas = new DesignCanvasService(sessions, store)
  let changes = 0
  const resources = createFixtureResources()
  const handle = uiTools({ catalog: designCatalogSource(resources), resources, source: async () => 'respub', canvas, sessions, media: {} as any, request: async <T>() => ({} as T), notify(method) { if (method === DESIGN_CANVAS_CHANGED) changes++ }, mcpServers: async () => [], resolveStyleChoice() {} })
  const call = async <T>(tool: string, args: Record<string, unknown>): Promise<T> => {
    const result = await handle(tool, { sessionId: 's', ...args }, { headers: {}, signal: new AbortController().signal, progress: async () => {} })
    if (result.isError) throw new Error(JSON.stringify(result.content))
    return (result.structuredContent as { result: T }).result
  }
  const stage = async (format: CanvasMediaUploadFormat, bytes: Buffer) => {
    const { uploadId } = await call<{ uploadId: string }>('canvas_export_upload', { action: 'begin', format, bytes: bytes.length, purpose: 'import' })
    t.after(() => canvas.exportUpload('s', { action: 'cancel', uploadId }))
    for (let offset = 0; offset < bytes.length; offset += CANVAS_EXPORT_CHUNK_BYTES) await call('canvas_export_upload', { action: 'append', uploadId, offset, data: bytes.subarray(offset, offset + CANVAS_EXPORT_CHUNK_BYTES).toString('base64') })
    return uploadId
  }
  return { workspace, store, location, canvas, handle, call, stage, changes: () => changes, assets: (kind: string) => readdirSync(join(workspace, '.monkeyai/design/canvas/assets', kind)) }
}
const video = Buffer.concat([Buffer.alloc(4), Buffer.from('ftypisom'), Buffer.alloc(64)])
const wav = (size: number) => { const bytes = Buffer.alloc(size, 0xa5); bytes.write('RIFF'); bytes.write('WAVE', 8); return bytes }

test('88-second WAV and silent video cross the 20 MiB HTTP boundary in small requests and commit together', async t => {
  const f = fixture(t), audio = wav(88 * 48_000 * 2 * 2 + 44)
  assert.ok(Math.ceil(audio.length / 3) * 4 > 20 * 1024 * 1024, '整份 Base64 请求必定超限')
  const endpoint = new UiMcpEndpoint({ name: 'media-test', version: '1', tools: UI_TOOLS, call: f.handle })
  const server = await startLoopbackMcp({ name: 'media-test', maxBodyBytes: 20 * 1024 * 1024, authenticate: token => token === 'test', routes: { '/mcp': endpoint.route }, binaryRoutes: { '/mcp': canvasMediaUpload(f.canvas) } })
  t.after(async () => { await endpoint.close(); await server.close() })
  const sizes: number[] = [], binarySizes: number[] = []
  const client = new Client({ name: 'test', version: '1' })
  await client.connect(new StreamableHTTPClientTransport(new URL(server.url('/mcp')), { requestInit: { headers: { Authorization: 'Bearer test' } }, fetch: async (input, init) => {
    if (typeof init?.body === 'string') sizes.push(Buffer.byteLength(init.body))
    return fetch(input, init)
  } }))
  t.after(() => client.close())
  const call = async <T>(name: string, args: Record<string, unknown>): Promise<T> => {
    const result = await client.callTool({ name, arguments: { sessionId: 's', ...args } })
    assert.notEqual(result.isError, true, JSON.stringify(result.content))
    return (result.structuredContent as { result: T }).result
  }
  const upload = async (format: 'mp4' | 'wav', bytes: Buffer) => {
    const { uploadId } = await call<{ uploadId: string }>('canvas_export_upload', { action: 'begin', format, bytes: bytes.length, purpose: 'import' })
    t.after(() => f.canvas.exportUpload('s', { action: 'cancel', uploadId }))
    for (let offset = 0; offset < bytes.length; offset += CANVAS_EXPORT_CHUNK_BYTES) {
      const chunk = bytes.subarray(offset, offset + CANVAS_EXPORT_CHUNK_BYTES)
      const response = await fetch(server.url('/mcp'), { method: 'POST', headers: { Authorization: 'Bearer test', 'Content-Type': 'application/octet-stream', [CAPABILITY_SESSION_HEADER]: 's', [CANVAS_UPLOAD_ID_HEADER]: uploadId, [CANVAS_UPLOAD_OFFSET_HEADER]: String(offset) }, body: chunk })
      assert.equal(response.status, 200)
      assert.deepEqual(await response.json(), { receivedBytes: offset + chunk.length })
      binarySizes.push(chunk.length)
    }
    return uploadId
  }
  const videoId = await upload('mp4', video), audioId = await upload('wav', audio)
  assert.equal(f.store.get(f.location).nodes.length, 0, '上传期间不能出现半份结果')
  const result = await call<CanvasMediaResponse>('canvas_import_extracted_media', { video: { uploadId: videoId, name: '无声.mp4' }, audio: { uploadId: audioId, name: '音频.wav' }, x: 100, y: 100, width: 800, height: 450, durationMs: 88_000 })
  assert.deepEqual(result.document.nodes.map(node => node.type), ['video', 'audio'])
  for (const node of result.document.nodes) {
    assert.ok(node.type === 'video' || node.type === 'audio')
    assert.deepEqual(readFileSync(join(f.workspace, '.monkeyai/design/canvas', node.source!)), node.type === 'video' ? video : audio)
  }
  assert.equal(f.changes(), 1, '两个结果只通知一次原子画布改动')
  assert.ok(sizes.every(size => size < 1024), 'MCP 只传小型控制请求，不传文件内容')
  assert.ok(binarySizes.every(size => size <= CANVAS_EXPORT_CHUNK_BYTES))
  assert.equal(binarySizes.reduce((total, size) => total + size, 0), video.length + audio.length, '二进制请求总量等于原文件，没有 Base64 膨胀')
})

test('binary upload rejects invalid credentials, offsets, empty or oversized bodies without advancing the file', async t => {
  const f = fixture(t)
  const server = await startLoopbackMcp({ name: 'media-test', authenticate: token => token === 'test', routes: { '/mcp': async (_req, res) => { res.end('{}') } }, binaryRoutes: { '/mcp': canvasMediaUpload(f.canvas) } })
  t.after(() => server.close())
  const { uploadId } = await f.call<{ uploadId: string }>('canvas_export_upload', { action: 'begin', format: 'mp4', bytes: video.length })
  t.after(() => f.canvas.exportUpload('s', { action: 'cancel', uploadId }))
  const send = (bytes: Buffer, headers: Record<string, string> = {}) => fetch(server.url('/mcp'), { method: 'POST', headers: { Authorization: 'Bearer test', 'Content-Type': 'application/octet-stream', [CAPABILITY_SESSION_HEADER]: 's', [CANVAS_UPLOAD_ID_HEADER]: uploadId, [CANVAS_UPLOAD_OFFSET_HEADER]: '0', ...headers }, body: bytes })
  for (const [bytes, headers, status] of [
    [video, { Authorization: 'Bearer wrong' }, 401],
    [video, { Origin: 'https://untrusted.test' }, 403],
    [video, { [CAPABILITY_SESSION_HEADER]: 'other' }, 400],
    [video, { [CANVAS_UPLOAD_ID_HEADER]: 'unknown' }, 400],
    [video, { [CANVAS_UPLOAD_OFFSET_HEADER]: '1' }, 400],
    [video, { [CANVAS_UPLOAD_OFFSET_HEADER]: '0.0' }, 400],
    [video, { [CANVAS_UPLOAD_OFFSET_HEADER]: '9007199254740992' }, 400],
    [Buffer.alloc(0), {}, 400],
    [Buffer.alloc(CANVAS_EXPORT_CHUNK_BYTES + 1), {}, 413],
    [Buffer.alloc(video.length + 1), {}, 400],
  ] as const) {
    const response = await send(bytes, headers)
    assert.equal(response.status, status); await response.arrayBuffer()
  }
  const accepted = await send(video)
  assert.equal(accepted.status, 200)
  assert.deepEqual(await accepted.json(), { receivedBytes: video.length })
  const duplicate = await send(video)
  assert.equal(duplicate.status, 400); await duplicate.arrayBuffer()
  const imported = await f.canvas.importVideo('s', { name: 'raw.mp4', uploadId, x: 0, y: 0, width: 800, height: 450, durationMs: 1000 })
  assert.deepEqual(readFileSync(join(f.workspace, '.monkeyai/design/canvas', imported.node.source!)), video)
  assert.deepEqual(readdirSync(join(f.workspace, '.monkeyai/media/exports')), [])
})

for (const failure of ['invalid-audio', 'invalid-group', 'write-failed'] as const) test(`separation ${failure} leaves neither nodes nor copied files`, async t => {
  const f = fixture(t)
  const videoId = await f.stage('mp4', video), audioId = await f.stage('wav', failure === 'invalid-audio' ? video : wav(100))
  if (failure === 'write-failed') t.mock.method(f.store, 'apply', () => { throw new Error('disk write failed') })
  const before = f.store.get(f.location)
  await assert.rejects(f.call('canvas_import_extracted_media', { video: { uploadId: videoId, name: '无声.mp4' }, audio: { uploadId: audioId, name: '音频.wav' }, ...(failure === 'invalid-group' ? { groupId: 'missing' } : {}), x: 100, y: 100, width: 800, height: 450, durationMs: 88_000 }))
  assert.deepEqual(f.store.get(f.location), before)
  assert.equal(f.changes(), 0)
  assert.deepEqual(f.assets('videos'), [])
  assert.deepEqual(f.assets('audio'), [])
  assert.deepEqual(readdirSync(join(f.workspace, '.monkeyai/media/exports')), [])
})

test('a post-write failure recovers both nodes without deleting referenced files or inviting a duplicate retry', async t => {
  const f = fixture(t), videoId = await f.stage('mp4', video), audioId = await f.stage('wav', wav(100))
  const apply = f.store.apply.bind(f.store)
  t.mock.method(f.store, 'apply', (...args: Parameters<typeof apply>) => { apply(...args); throw new Error('directory sync failed after commit') })
  const result = await f.call<CanvasMediaResponse>('canvas_import_extracted_media', { video: { uploadId: videoId, name: '无声.mp4' }, audio: { uploadId: audioId, name: '音频.wav' }, x: 100, y: 100, width: 800, height: 450, durationMs: 88_000 })
  assert.equal(result.nodeIds.length, 2)
  assert.equal(f.store.get(f.location).nodes.length, 2)
  assert.equal(f.assets('videos').length, 1)
  assert.equal(f.assets('audio').length, 1)
})

for (const format of ['mp4', 'webm', 'wav', 'mp3', 'm4a'] as const) test(`chunked ${format} imports into project resources and tracks without extra containers`, async t => {
  const f = fixture(t), kind = format === 'mp4' || format === 'webm' ? 'video' : 'audio'
  const bytes = format === 'wav' ? wav(100) : format === 'mp3' ? Buffer.from('ID3-audio-data') : format === 'webm' ? Buffer.from([0x1a, 0x45, 0xdf, 0xa3, 0, 0]) : video
  const project = await f.canvas.createMediaProject('s', { projectKind: 'video', x: 0, y: 0 })
  const uploadId = await f.stage(format, bytes)
  const source = await f.call<{ source: string }>('canvas_import_project_source', { nodeId: project.node.id, kind, name: `local.${format}`, uploadId })
  assert.deepEqual(readFileSync(join(f.workspace, '.monkeyai/design/canvas', source.source)), bytes)
  assert.deepEqual(f.store.get(f.location).nodes[0], project.node, '准备资源不提前保存草稿')
  const secondId = await f.stage(format, bytes)
  const appended = await f.call<CanvasMediaResponse>('canvas_append_media_project', { nodeId: project.node.id, kind, name: `local.${format}`, uploadId: secondId, durationMs: 3000 })
  const updated = appended.document.nodes[0]
  assert.equal(updated.type, 'media-project')
  assert.ok(updated.type === 'media-project')
  assert.equal(updated.tracks.flatMap(track => track.clips).length, 1)
  assert.equal(appended.document.nodes.length, 1)
})
