/**
 * [INPUT]: 使用桌面工具入口、临时工作区和本地画布服务。
 * [OUTPUT]: 验证物件创建、生成与恢复写入正确的画布状态和文件；核对 GIF 序列十语命名与既有调用回退。
 * 直接画布编辑校验观察版本；旧调用可省略版本。
 * [POS]: 设计服务与桌面之间的集成回归，复用实际持久化实现。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
import assert from 'node:assert/strict'
import test, { type TestContext } from 'node:test'
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import sharp from 'sharp'
import type { CanvasMediaResponse, CanvasNode, VideoCanvasNode, VideoModelConfig } from '@monkeyai/protocol'
import { CanvasTools } from '../src/canvas/tools.ts'
import { CanvasStore } from '../src/canvas/store.ts'
import { DesignCanvasService } from '../src/canvas/service.ts'
import { MediaArtifactStore } from '../src/media/artifacts.ts'
import { MediaService } from '../src/media/media-service.ts'
import { mediaTools } from '../src/media/tools.ts'
import { assertMediaTarget } from '../src/media/production-guard.ts'
import type { DesignSessions } from '../src/sessions.ts'
import { uiTools } from '../src/ui.ts'
import { designCatalogSource } from '../src/catalog/catalog.ts'
import { createFixtureResources } from './resource-fixtures.ts'

async function fixture(t: TestContext, titleRequest?: (params: { sessionId: string; prompt: string; contentOnly?: boolean }) => Promise<{ title?: string } | void>, videoConfig?: VideoModelConfig) {
  const cwd = mkdtempSync(join(tmpdir(), 'canvas-direct-generation-'))
  t.after(() => rmSync(cwd, { recursive: true, force: true }))
  const sessions = { context: async (sessionId: string) => ({ sessionId, cwd, payload: { canvasId: 'canvas', designType: 'video' } }) } as unknown as DesignSessions
  const canvases = new CanvasStore()
  canvases.create(cwd, { id: 'canvas', title: 'Direct generation' })
  const canvas = new DesignCanvasService(sessions, canvases)
  const artifacts = new MediaArtifactStore(sessions)
  const png = await sharp({ create: { width: 16, height: 9, channels: 3, background: '#123456' } }).png().toBuffer()
  const mp4 = Buffer.concat([Buffer.alloc(4), Buffer.from('ftypisom'), Buffer.from('video')])
  writeFileSync(join(cwd, 'reference.png'), png)
  writeFileSync(join(cwd, 'original.mp4'), mp4)
  const requests: Array<{ path: string; body?: Record<string, any> }> = []
  const modelIds: Array<string | undefined> = []
  const media = new MediaService({
    resolveModel: () => ({ id: 'image', protocol: 'monkeyai_image', baseUrl: 'https://gateway.test/v1', apiKey: 'key', model: 'image@image', config: { qualities: ['1K', '2K'], aspect_ratios: ['1:1', '9:16'], allowed_aspect_ratios: { '1K': ['1:1', '9:16'], '2K': ['9:16'] } } }),
    resolveVideoModel: (_sessionId, modelId) => {
      modelIds.push(modelId)
      return modelId === 'chosen-video' ? { id: modelId, protocol: 'monkeyai_video', baseUrl: 'https://gateway.test/v1', apiKey: 'key', model: 'upstream@chosen-video', config: videoConfig } : null
    },
    readSource: (sessionId, sourcePath, options) => artifacts.read(sessionId, sourcePath, options),
    saveArtifact: (sessionId, input) => artifacts.save(sessionId, input),
    fetch: async (input, init) => {
      const path = new URL(String(input)).pathname
      const body = typeof init?.body === 'string' ? JSON.parse(init.body) : undefined
      requests.push({ path, body })
      if (path.endsWith('/inputs')) return Response.json({ file_id: `ref-${requests.length}` }, { status: 201 })
      if (path === '/v1/videos/generations' || path === '/v1/videos/tasks/task') {
        const square = body?.params?.aspect_ratio === '1:1'
        return Response.json({ id: 'task', status: 'succeeded', output: { url: '/v1/video.mp4', mime_type: 'video/mp4', width: square ? 720 : 1280, height: square ? 720 : 720, duration_ms: videoConfig && typeof body?.params?.duration_seconds === 'number' ? body.params.duration_seconds * 1000 : 6000, byte_size: mp4.length } }, { status: 202 })
      }
      if (path === '/v1/video.mp4') return new Response(mp4, { headers: { 'content-type': 'video/mp4' } })
      if (path === '/v1/images/generations' || path === '/v1/images/edits') return Response.json({ id: 'image-task', status: 'succeeded', outputs: [{ url: '/v1/image.png', mime_type: 'image/png' }] }, { status: 202 })
      if (path === '/v1/image.png') return new Response(png, { headers: { 'content-type': 'image/png' } })
      throw new Error(`unexpected_gateway_request:${path}`)
    },
  })
  const notifications: string[] = []
  const titleRequests: Array<{ method: string; params: unknown }> = []
  const makeHandle = () => uiTools({ catalog: designCatalogSource(createFixtureResources()), resources: createFixtureResources(), source: async () => 'respub', canvas, media, sessions, request: async <T>(method: string, params: unknown) => {
    assert.equal(method, '_monkeyai/session/generate-title', 'agent_must_not_be_called')
    titleRequests.push({ method, params })
    return (await titleRequest?.(params as { sessionId: string; prompt: string; contentOnly?: boolean }) ?? {}) as T
  }, notify: method => { notifications.push(method) }, mcpServers: async () => [], resolveStyleChoice: () => {} })
  let handle = makeHandle()
  const call = (input: Record<string, unknown>) => handle('canvas_generate_media', { sessionId: 'session', ...input }, { headers: {}, signal: new AbortController().signal, progress: async () => {} })
  return { cwd, artifacts, canvas, media, requests, modelIds, notifications, titleRequests, call, invoke: (name: string, args: Record<string, unknown>) => handle(name, args, { headers: {}, signal: new AbortController().signal, progress: async () => {} }), restart: () => { handle = makeHandle() } }
}

const titleSettled = () => new Promise<void>(resolve => setImmediate(resolve))
const videoInput = { kind: 'video', model: 'chosen-video', mode: 'text_to_video', references: [], parameters: {} }

test('直接画布编辑拒绝过期或无效的观察版本，旧调用可以省略版本', async t => {
  const f = await fixture(t)
  const sessionId = 'session'
  const { node } = await f.canvas.createBlankImage(sessionId, { x: 0, y: 0 })
  const before = (await f.canvas.get(sessionId)).document
  const operation = { type: 'node.move', nodeId: node.id, x: 12, y: 23 }
  const edit = (extra: Record<string, unknown>) => f.invoke('canvas_apply', { sessionId, operation, ...extra })
  for (const [revision, reason] of [[before.revision! - 1, 'canvas_revision_conflict'], ['1', 'invalid_canvas_revision'], [-1, 'invalid_canvas_revision']] as const) {
    const rejected = await edit({ expectedRevision: revision })
    assert.equal(rejected.isError, true)
    assert.deepEqual(rejected.content, [{ type: 'text', text: reason }])
  }
  assert.deepEqual((await f.canvas.get(sessionId)).document, before)
  assert.equal(f.notifications.length, 0)
  assert.ok(!(await edit({ expectedRevision: before.revision })).isError)
  assert.ok(!(await edit({})).isError)
  assert.equal((await f.canvas.get(sessionId)).document.revision, before.revision! + 2)
})

test('UI prepares workspace or local project sources without creating canvas nodes or saving draft tracks', async t => {
  const f = await fixture(t)
  const project = (await f.canvas.createMediaProject('session', { projectKind: 'video', x: 0, y: 0 })).node
  const before = (await f.canvas.get('session')).document
  for (const [kind, sourcePath, folder] of [['image', 'reference.png', 'images'], ['video', 'original.mp4', 'videos']] as const) {
    const result = await f.invoke('canvas_import_project_source', { sessionId: 'session', nodeId: project.id, kind, sourcePath })
    assert.equal(result.isError, undefined, JSON.stringify(result))
    assert.match(JSON.stringify(result), new RegExp(`assets/${folder}/`))
  }
  const png = await sharp({ create: { width: 2, height: 2, channels: 4, background: '#abc' } }).png().toBuffer()
  const dataUrl = `data:image/png;base64,${png.toString('base64')}`
  const local = await f.invoke('canvas_import_project_source', { sessionId: 'session', nodeId: project.id, kind: 'image', name: '本地图片', dataUrl })
  assert.equal(local.isError, undefined, JSON.stringify(local))
  const both = await f.invoke('canvas_import_project_source', { sessionId: 'session', nodeId: project.id, kind: 'image', sourcePath: 'reference.png', name: '本地图片', dataUrl })
  assert.equal(both.isError, true)
  assert.deepEqual((await f.canvas.get('session')).document, before)
  assert.equal(f.notifications.length, 0)
  const invalid = await f.invoke('canvas_import_project_source', { sessionId: 'session', nodeId: project.id, kind: 'text', sourcePath: 'reference.png' })
  assert.equal(invalid.isError, true)
})

test('桌面创建物件时保存给定名称、轨道名和空白网页语言，原有物件保留原文', async t => {
  const f = await fixture(t)
  const add = async (method: string, args: Record<string, unknown> = {}) => {
    const created = await f.invoke(method, { sessionId: 'session', x: 40, y: 50, ...args })
    assert.notEqual(created.isError, true, JSON.stringify(created.content))
    const { nodeIds, document } = (created.structuredContent as { result: CanvasMediaResponse }).result
    return document.nodes.find(node => node.id === nodeIds[0])!
  }
  const old = await add('canvas_create_video')
  assert.equal(old.title, '视频容器')
  for (const [kind, title] of [['image', '画像枠'], ['video', '動画枠'], ['text', 'مربع نص']] as const) {
    assert.equal((await add('canvas_create_' + kind, { title })).title, title)
  }
  const project = await add('canvas_create_media_project', { projectKind: 'video', title: 'مشروع فيديو', initialTrackName: 'مسار الفيديو ١' })
  assert.ok(project.type === 'media-project')
  assert.equal(project.tracks[0]?.name, 'مسار الفيديو ١')
  const page = await add('canvas_create_html', { title: 'نموذج أولي للويب', language: 'ar' })
  assert.ok(page.type === 'html')
  assert.match(readFileSync(join(f.cwd, '.monkeyai', 'design', 'canvas', page.entry), 'utf8'), /<html lang="ar" dir="rtl">/)
  const persisted = (await f.canvas.get('session')).document
  for (const item of [old, page, project]) assert.equal(persisted.nodes.find(node => node.id === item.id)?.title, item.title)
})

test('桌面展开真实 GIF 时按十语命名，已有来源、帧时长和已存标题独立于后续操作语言', async t => {
  const f = await fixture(t)
  const bytes = await sharp(Buffer.from([255, 0, 0, 255, 0, 0, 255, 255]), { raw: { width: 1, height: 2, channels: 4, pageHeight: 1 } })
    .gif({ delay: [100, 250], loop: 3 }).toBuffer()
  const image = (await f.canvas.importImage('session', { name: '旅程-$&.gif', dataUrl: 'data:image/gif;base64,' + bytes.toString('base64'), x: 12, y: 24 })).node
  const names = [
    ['zh-CN', '时间轴', '帧'], ['en-US', 'Timeline', 'Frame'], ['zh-TW', '時間軸', '影格'],
    ['ja-JP', 'タイムライン', 'フレーム'], ['ko-KR', '타임라인', '프레임'], ['es-419', 'Línea de tiempo', 'Fotograma'],
    ['fr-FR', 'Timeline', 'Image'], ['de-DE', 'Zeitleiste', 'Einzelbild'], ['ru-RU', 'Шкала времени', 'Кадр'],
    ['ar', 'المخطط الزمني', 'إطار'], ['old-client', '时间轴', '帧'],
  ]
  const saved = new Map<string, string>()
  for (const [language, timeline, frame] of names) {
    const legacy = language === 'old-client'
    const result = await f.invoke('canvas_expand_gif_timeline', { sessionId: 'session', nodeId: image.id, ...(legacy ? {} : { language }), startMs: 50 })
    assert.notEqual(result.isError, true, JSON.stringify(result.content))
    const { document, nodeIds } = (result.structuredContent as { result: CanvasMediaResponse }).result
    const node = document.nodes.find(item => item.id === nodeIds[0])!
    assert.ok(node.type === 'video')
    assert.equal(node.title, `${image.title} · ${timeline}`)
    const format = new Intl.NumberFormat(legacy ? 'zh-CN' : language, { useGrouping: false })
    assert.deepEqual(node.clips?.map(clip => [clip.title, clip.startMs, clip.durationMs]), [[frame + ' ' + format.format(1), 0, 50], [frame + ' ' + format.format(2), 50, 250]])
    assert.equal(node.loopCount, 3)
    saved.set(node.id, node.title!)
  }
  const target = (await f.canvas.createBlankVideo('session', { x: 0, y: 0, title: 'My 序列' })).node
  const added = await f.invoke('canvas_append_video_images', { sessionId: 'session', nodeId: target.id, language: 'es-419', images: [{ imageNodeId: image.id, expandGif: true }] })
  assert.notEqual(added.isError, true, JSON.stringify(added.content))
  const persisted = (await f.canvas.get('session')).document
  const sequence = persisted.nodes.find(node => node.id === target.id)!
  assert.ok(sequence.type === 'video')
  assert.equal(sequence.title, 'My 序列')
  assert.deepEqual(sequence.clips?.map(clip => clip.title), [image.title + ' · Fotograma 1', image.title + ' · Fotograma 2'])
  assert.deepEqual(persisted.nodes.find(node => node.id === image.id), image)
  for (const [id, title] of saved) assert.equal(persisted.nodes.find(node => node.id === id)?.title, title)
  const badRange = await f.invoke('canvas_expand_gif_timeline', { sessionId: 'session', nodeId: image.id, startMs: -1 })
  assert.equal(badRange.isError, true)
  assert.match(JSON.stringify(badRange.content), /invalid_canvas_gif_range/)
  await f.canvas.apply('session', { type: 'node.update', nodeId: image.id, patch: { type: 'image', locked: true } })
  const locked = await f.invoke('canvas_expand_gif_timeline', { sessionId: 'session', nodeId: image.id })
  assert.equal(locked.isError, true)
  assert.match(JSON.stringify(locked.content), /canvas_node_locked/)
})

test('HTML UI saves require a current file baseline even before an Agent commit', async t => {
  const f = await fixture(t)
  const original = '<!doctype html><html><body>original</body></html>'
  const agent = '<!doctype html><html><body>Agent update</body></html>'
  const page = await f.canvas.createHtml('session', { content: original, freeform: true, draft: false, userInitiated: true })
  const revision = (await f.canvas.get('session')).document.updatedAt
  const entry = join(page.artifactPath, 'index.html')
  writeFileSync(entry, agent)
  const missing = await f.invoke('canvas_update_html', { sessionId: 'session', nodeId: page.node.id, content: '<p>missing baseline</p>' })
  assert.equal(missing.isError, true)
  const stale = await f.invoke('canvas_update_html', { sessionId: 'session', nodeId: page.node.id, content: '<p>stale</p>', expectedContent: original })
  assert.equal(stale.isError, true)
  assert.match(JSON.stringify(stale), /canvas_html_content_conflict/)
  assert.equal(readFileSync(entry, 'utf8'), agent)
  assert.equal((await f.canvas.get('session')).document.updatedAt, revision)
  const fresh = await f.invoke('canvas_update_html', { sessionId: 'session', nodeId: page.node.id, content: '<p>fresh</p>', expectedContent: agent })
  assert.equal(fresh.isError, undefined)
  assert.equal(readFileSync(entry, 'utf8'), '<p>fresh</p>')
  assert.deepEqual(f.canvas.activity.tasks('session'), [])
})

test('AI video titles replace fallback titles after completion and survive retries and process restoration', async t => {
  let resolveTitle!: (result: { title: string }) => void
  const f = await fixture(t, () => new Promise(resolve => { resolveTitle = resolve }))
  const blank = await f.canvas.createBlankVideo('session', { x: 0, y: 0 })
  const input = { ...videoInput, nodeId: blank.node.id, prompt: '做一段视频，雨夜街头的行人撑着伞，镜头缓慢推进' }
  await f.call(input)
  assert.equal((await f.canvas.get('session')).document.nodes[0].title, '做一段视频')
  resolveTitle({ title: '雨夜街头' })
  await titleSettled()
  const video = (await f.canvas.get('session')).document.nodes[0] as VideoCanvasNode
  assert.equal(video.title, '雨夜街头')
  assert.equal(video.titleSource, 'prompt')
  f.restart()
  await f.call({ ...input, retry: true })
  await f.call(input)
  assert.equal(f.titleRequests.length, 1, '相同提示词、重试和重建不重复总结')
  assert.equal((await f.canvas.get('session')).document.nodes[0].title, '雨夜街头')
  await f.call({ ...input, prompt: '新的场景' })
  assert.equal(f.titleRequests.length, 2, '新提示词重新总结')
  resolveTitle({ title: '山间日出' })
  await titleSettled()
  assert.equal((await f.canvas.get('session')).document.nodes[0].title, '山间日出')
})

test('active generation publishes only its target and rejects UI writes there while other containers remain editable', async t => {
  const f = await fixture(t)
  const target = await f.canvas.createBlankVideo('session', { x: 0, y: 0 })
  const other = await f.canvas.createBlankVideo('session', { x: 500, y: 0 })
  await f.canvas.apply('session', { type: 'node.batch', operations: [
    { type: 'node.create', node: { id: 'group', type: 'group', x: 0, y: 0, width: 1000, height: 400, zIndex: 2 } },
    { type: 'node.update', nodeId: target.node.id, patch: { type: 'video', groupId: 'group' } },
    { type: 'node.update', nodeId: other.node.id, patch: { type: 'video', groupId: 'group' } },
  ] })
  const original = f.media.generateVideo.bind(f.media)
  let release!: () => void, started!: () => void
  const ready = new Promise<void>(resolve => { started = resolve })
  const gate = new Promise<void>(resolve => { release = resolve })
  f.media.generateVideo = async (...args) => { const result = await original(...args); started(); await gate; return result }
  const pending = f.call({ ...videoInput, nodeId: target.node.id, prompt: '任务目标' })
  try {
    await ready
    const snapshot = await f.invoke('canvas_get', { sessionId: 'session' })
    const data = (snapshot.structuredContent as any).result
    assert.deepEqual(data.activity.tasks, [{ nodeId: target.node.id, kind: 'generating' }])
    const blocked = await f.invoke('canvas_apply', { sessionId: 'session', operation: { type: 'node.move', nodeId: target.node.id, x: 100, y: 100 } })
    assert.equal(blocked.isError, true)
    assert.match(JSON.stringify(blocked), /canvas_node_busy/)
    const blockedGroup = await f.invoke('canvas_apply', { sessionId: 'session', operation: { type: 'node.move', nodeId: 'group', x: 100, y: 100 } })
    assert.equal(blockedGroup.isError, true, '不能借移动整组修改运行中的成员')
    const moved = await f.invoke('canvas_apply', { sessionId: 'session', operation: { type: 'node.move', nodeId: other.node.id, x: 700, y: 50 } })
    assert.equal(moved.isError, undefined)
    assert.equal((await f.canvas.get('session')).document.nodes.find(node => node.id === other.node.id)?.x, 700)
    assert.ok(f.notifications.includes('notifications/monkeyai/canvas/activity'))
  } finally { release(); await pending }
  assert.deepEqual(f.canvas.activity.tasks('session'), [])
})

test('all UI container kinds isolate activity locks, including group siblings and other sessions', async t => {
  const f = await fixture(t)
  const base = { x: 0, y: 0, width: 200, height: 100, zIndex: 1 }
  const textStyle = { fontFamily: 'Arial', fontSize: 14, fontWeight: 400, color: '#000000', textAlign: 'left' as const, lineHeight: 1.5, letterSpacing: 0 }
  const nodes: CanvasNode[] = [
    { ...base, id: 'image', type: 'image', source: 'assets/images/image.png' },
    { ...base, id: 'video', type: 'video', source: 'assets/videos/video.mp4' },
    { ...base, id: 'sequence', type: 'video', clips: [{ id: 'frame', source: 'assets/images/frame.png', startMs: 0, durationMs: 1000 }] },
    { ...base, id: 'audio', type: 'audio', source: 'assets/audio/audio.wav', durationMs: 5000 },
    { ...base, ...textStyle, id: 'text', type: 'text', content: '文本' },
    { ...base, id: 'html', type: 'html', entry: 'artifacts/html/index.html' },
    { ...base, id: 'slide', type: 'html', entry: 'artifacts/slide/index.html', slideIndex: 1 },
    { ...base, id: 'video-project', type: 'media-project', projectKind: 'video', durationMs: 0, tracks: [] },
    { ...base, id: 'audio-project', type: 'media-project', projectKind: 'audio', durationMs: 0, tracks: [] },
    { ...base, id: 'group', type: 'group' },
    { ...base, ...textStyle, id: 'member-a', type: 'text', content: '成员 A', groupId: 'group' },
    { ...base, ...textStyle, id: 'member-b', type: 'text', content: '成员 B', groupId: 'group' },
  ]
  const created = await f.invoke('canvas_apply', { sessionId: 'session', operation: { type: 'node.batch', operations: nodes.map(node => ({ type: 'node.create', node })) } })
  assert.equal(created.isError, undefined, JSON.stringify(created))
  for (const kind of ['processing', 'generating'] as const) {
    for (const target of nodes) {
      await f.canvas.activity.run('session', [target.id], kind, async () => {
        assert.deepEqual(f.canvas.activity.tasks('session'), [{ nodeId: target.id, kind }])
        for (const candidate of nodes) {
          const blocked = candidate.id === target.id || target.id === 'group' && candidate.groupId === 'group' || target.groupId === 'group' && candidate.id === 'group'
          const result = await f.invoke('canvas_apply', { sessionId: 'session', operation: { type: 'node.move', nodeId: candidate.id, x: 10, y: 20 } })
          assert.equal(result.isError === true, blocked, `${kind}: ${target.id} 不应误锁 ${candidate.id}: ${JSON.stringify(result)}`)
        }
        const otherSession = await f.invoke('canvas_apply', { sessionId: 'other', operation: { type: 'node.move', nodeId: target.id, x: 30, y: 40 } })
        assert.equal(otherSession.isError, undefined, '同名节点在另一会话不受当前会话锁影响')
      })
      assert.deepEqual(f.canvas.activity.tasks('session'), [])
    }
  }
})

test('concurrent video containers receive independent AI titles before media finishes', async t => {
  const resolvers = new Map<string, (result: { title: string }) => void>()
  const f = await fixture(t, ({ prompt }) => new Promise(resolve => { resolvers.set(prompt, resolve) }))
  const first = await f.canvas.createBlankVideo('session', { x: 0, y: 0 })
  const second = await f.canvas.createBlankVideo('session', { x: 500, y: 0 })
  const generateVideo = f.media.generateVideo.bind(f.media)
  let release!: () => void
  const pending = new Promise<void>(resolve => { release = resolve })
  let accepted!: () => void
  const ready = new Promise<void>(resolve => { accepted = resolve })
  let count = 0
  f.media.generateVideo = async (...args) => {
    const result = await generateVideo(...args)
    if (++count === 2) accepted()
    await pending
    return result
  }
  const calls = [first, second].map((node, index) => f.call({ ...videoInput, nodeId: node.node.id, prompt: `提示词${index}` }))
  try {
    await ready
    resolvers.get('提示词1')!({ title: '夕阳海浪' })
    resolvers.get('提示词0')!({ title: '窗边橘猫' })
    await titleSettled()
    const { document } = await f.canvas.get('session')
    assert.deepEqual([first, second].map(item => document.nodes.find(node => node.id === item.node.id)?.title), ['窗边橘猫', '夕阳海浪'])
  } finally {
    release()
    for (const result of await Promise.all(calls)) assert.equal(result.isError, undefined)
  }
  const { document } = await f.canvas.get('session')
  assert.deepEqual([first, second].map(item => document.nodes.find(node => node.id === item.node.id)?.title), ['窗边橘猫', '夕阳海浪'], '媒体写回不覆盖 AI 标题')
})

test('late AI titles cannot overwrite a newer prompt, manual rename or replacement video', async t => {
  for (const action of ['prompt', 'rename', 'replace', 'delete']) {
    const resolvers: Array<(result: { title: string }) => void> = []
    const f = await fixture(t, () => new Promise(resolve => { resolvers.push(resolve) }))
    const blank = await f.canvas.createBlankVideo('session', { x: 0, y: 0 })
    const input = { ...videoInput, nodeId: blank.node.id, prompt: '旧的提示词' }
    await f.call(input)
    if (action === 'prompt') {
      await f.call({ ...input, prompt: '新的提示词' })
      resolvers[1]({ title: '新的 AI 标题' })
      await titleSettled()
    } else if (action === 'rename') {
      await f.canvas.apply('session', { type: 'node.update', nodeId: blank.node.id, patch: { type: 'video', title: '我的标题' } })
    } else if (action === 'replace') {
      await f.canvas.createVideo('session', { sourcePath: 'original.mp4', replaceNodeId: blank.node.id, durationMs: 3000, prompt: '替换视频' })
    } else {
      await f.canvas.apply('session', { type: 'node.delete', nodeId: blank.node.id })
    }
    const before = (await f.canvas.get('session')).document.nodes
    resolvers[0]({ title: '过期的 AI 标题' })
    await titleSettled()
    assert.deepEqual((await f.canvas.get('session')).document.nodes, before, action)
  }
})

test('empty AI title keeps fallback and is not requested again on retry', async t => {
  const f = await fixture(t, async () => ({ title: '  ' }))
  const blank = await f.canvas.createBlankVideo('session', { x: 0, y: 0 })
  const input = { ...videoInput, nodeId: blank.node.id, prompt: '海浪拍打礁石，落日余晖' }
  await f.call(input)
  await titleSettled()
  await f.call({ ...input, retry: true })
  assert.equal(f.titleRequests.length, 1)
  assert.equal((await f.canvas.get('session')).document.nodes[0].title, '海浪拍打礁石')
})

test('restoring an accepted video does not repeat a pending AI title request', async t => {
  let resolveTitle!: (result: { title: string }) => void
  const f = await fixture(t, () => new Promise(resolve => { resolveTitle = resolve }))
  const blank = await f.canvas.createBlankVideo('session', { x: 0, y: 0 })
  const generateVideo = f.media.generateVideo.bind(f.media)
  f.media.generateVideo = async (...args) => {
    await generateVideo(...args)
    throw new Error('interrupted_after_acceptance')
  }
  const input = { ...videoInput, nodeId: blank.node.id, prompt: '雨夜街头，行人撑伞' }
  const interrupted = await f.call(input)
  assert.equal(interrupted.isError, true)
  f.media.generateVideo = generateVideo
  f.restart()
  const resumed = await f.call({ ...input, retry: true })
  assert.equal(resumed.isError, undefined, JSON.stringify(resumed))
  assert.equal(f.titleRequests.length, 1)
  resolveTitle({ title: '雨夜行人' })
  await titleSettled()
  assert.equal((await f.canvas.get('session')).document.nodes[0].title, '雨夜行人')
})

test('personal Seedance audio and duration survive the UI gateway, canvas persistence and Agent import', async t => {
  const config: VideoModelConfig = {
    modes: ['reference_image_to_video'], defaults: { reference_image_to_video: { resolution: '720p', aspect_ratio: 'adaptive', duration_seconds: 6, generate_audio: true } },
    params: [{ name: 'resolution', type: 'string', choices: ['720p'] }, { name: 'aspect_ratio', type: 'string', choices: ['adaptive'] }, { name: 'duration_seconds', type: 'integer', min: 4, max: 30, step: 1 }, { name: 'generate_audio', type: 'boolean', choices: [true, false] }],
    references: [{ role: 'reference_image', media_type: 'image', max_count: 30, mime: ['image/png'], max_bytes: 10 << 20 }], reference_modes: [], prompt_max_characters: 2000, prompt_required_when: [{ modes: ['text_to_video'] }],
  }
  const f = await fixture(t, undefined, config)
  const target = await f.canvas.createVideo('session', { sourcePath: 'original.mp4', durationMs: 3000 })
  const result = await f.call({ nodeId: target.node.id, kind: 'video', model: 'chosen-video', prompt: '', mode: 'reference_image_to_video', references: [{ role: 'reference_image', source_path: 'reference.png' }], parameters: { resolution: '720p', aspect_ratio: 'adaptive', duration_seconds: 30, generate_audio: false } })
  assert.equal(result.isError, undefined, JSON.stringify(result))
  const node = (await f.canvas.get('session')).document.nodes.find(node => node.id === target.node.id) as VideoCanvasNode
  assert.equal(node.parameters?.generateAudio, false)
  assert.equal(node.parameters?.durationSeconds, 30)
  assert.equal(f.requests.find(request => request.path === '/v1/videos/generations')!.body!.params.generate_audio, false)
  assert.ok(node.source)
  const agentTools = new CanvasTools({ service: f.canvas, session: () => 'session', changed: () => {}, capture: async () => { throw new Error('not used') }, juryChanged: () => {} })
  const imported = await agentTools.handle('canvas_create_video', { source_path: (node.source.startsWith('.monkeyai') ? node.source : '.monkeyai/design/canvas/' + node.source), duration_ms: 30000, generation_parameters: { generate_audio: false, duration_seconds: 30 } }, { headers: {}, signal: new AbortController().signal, progress: async () => {} })
  assert.equal(imported.isError, undefined, JSON.stringify(imported))
  const importedNode = (imported.structuredContent as { node: VideoCanvasNode }).node
  assert.equal(importedNode.parameters?.generateAudio, false)
})

test('catalog-declared audio/video references and seed survive UI submission and canvas persistence', async t => {
  const config: VideoModelConfig = {
    modes: ['reference_image_to_video'], defaults: { reference_image_to_video: { resolution: '720P', aspect_ratio: '16:9', duration_seconds: 5 } },
    params: [{ name: 'resolution', type: 'string', choices: ['720P'] }, { name: 'aspect_ratio', type: 'string', choices: ['16:9'] }, { name: 'duration_seconds', type: 'integer', min: 4, max: 12 }, { name: 'seed', type: 'integer', min: 0, max: 1000 }],
    references: [
      { role: 'reference_audio', media_type: 'audio', max_count: 1, mime: ['audio/wav'], max_bytes: 30 << 20 },
      { role: 'reference_video', media_type: 'video', max_count: 1, mime: ['video/mp4'], max_bytes: 30 << 20 },
    ], reference_modes: [{ mode: 'reference_image_to_video', required_roles: [], optional_roles: ['reference_audio', 'reference_video'] }], prompt_max_characters: 2000,
  }
  const f = await fixture(t, undefined, config)
  writeFileSync(join(f.cwd, 'voice.wav'), Buffer.from('RIFF0000WAVEfmt '))
  await assert.rejects(f.artifacts.read('session', 'voice.wav'), /invalid_media_source/, '通用图片读取不因支持参考音频而放宽')
  await assert.rejects(f.artifacts.read('session', 'reference.png', { referenceMedia: 'audio' }), /invalid_media_source/, '不能把图片伪装成音频')
  const target = await f.canvas.createBlankVideo('session', { x: 0, y: 0 })
  const references = [{ role: 'reference_audio', source_path: 'voice.wav' }, { role: 'reference_video', source_path: 'original.mp4', start_seconds: 35, require_audio: false }]
  const input = { nodeId: target.node.id, kind: 'video', model: 'chosen-video', prompt: '按动作参考和声音生成', mode: 'reference_image_to_video', references, parameters: { seed: 0 } }
  const result = await f.call(input)
  assert.equal(result.isError, undefined, JSON.stringify(result))
  const request = f.requests.find(request => request.path === '/v1/videos/generations')!.body!
  assert.equal(request.params.seed, 0)
  assert.deepEqual(request.references, [{ role: 'reference_audio', file_id: 'ref-1' }, { role: 'reference_video', file_id: 'ref-2', start_seconds: 35, require_audio: false }])
  const saved = JSON.parse(readFileSync(join(f.cwd, '.monkeyai/design/canvas/generation-tasks/session', `${target.node.id}.json`), 'utf8'))
  assert.deepEqual(saved.request.references, references, '恢复请求不能丢失逐视频参考选项')
  const node = (await f.canvas.get('session')).document.nodes.find(node => node.id === target.node.id) as VideoCanvasNode
  assert.equal(node.parameters?.seed, 0)
  const uploads = f.requests.filter(request => request.path.endsWith('/inputs')).length
  await assert.rejects(f.media.generateVideo('session', { ...input, references: [...references, references[0]] }), /invalid_media_video_references/)
  assert.equal(f.requests.filter(request => request.path.endsWith('/inputs')).length, uploads, '参考素材超额在上传前拒绝')
  await assert.rejects(f.media.generateVideo('session', { ...input, parameters: { seed: 1.5 } }), /invalid_media_video_seed/)
  for (const options of [{ start_seconds: -1 }, { start_seconds: Infinity }, { start_seconds: NaN }, { start_seconds: '35' }, { require_audio: 'false' }, { require_audio: null }]) {
    await assert.rejects(f.media.generateVideo('session', { ...input, references: [{ role: 'reference_video', source_path: 'original.mp4', ...options }] }), /invalid_media_video_references/)
  }
  await assert.rejects(f.media.generateVideo('session', { ...input, references: [{ role: 'reference_audio', source_path: 'voice.wav', require_audio: false }] }), /invalid_media_video_references/)
  assert.equal(f.requests.filter(request => request.path.endsWith('/inputs')).length, uploads, '非法逐视频选项在上传前拒绝')
  await f.media.generateVideo('session', { ...input, references: [{ role: 'reference_video', source_path: 'original.mp4', start_seconds: 0, require_audio: true }] })
  const zeroReference = f.requests.filter(request => request.path === '/v1/videos/generations').at(-1)!.body!.references[0]
  assert.equal(zeroReference.role, 'reference_video')
  assert.match(zeroReference.file_id, /^ref-/)
  assert.equal(zeroReference.start_seconds, 0)
  assert.equal(zeroReference.require_audio, true)
  await f.media.generateVideo('session', { ...input, references: [{ role: 'reference_video', source_path: 'original.mp4' }] })
  assert.deepEqual(Object.keys(f.requests.filter(request => request.path === '/v1/videos/generations').at(-1)!.body!.references[0]).sort(), ['file_id', 'role'], '未设置选项不注入默认值')
  const tools = new CanvasTools({ service: f.canvas, session: () => 'session', changed: () => {}, capture: async () => { throw new Error('not used') }, juryChanged: () => {} })
  const imported = await tools.handle('canvas_create_video', { source_path: `.monkeyai/design/canvas/${node.source}`, duration_ms: 5000, generation_parameters: { seed: 0 } }, { headers: {}, signal: new AbortController().signal, progress: async () => {} })
  assert.equal(imported.isError, undefined, JSON.stringify(imported))
  assert.equal((imported.structuredContent as { node: VideoCanvasNode }).node.parameters?.seed, 0)
})

test('Agent can generate a video from a plan beside storyboards and save it without changing the plan', async t => {
  const f = await fixture(t)
  const plan = await f.canvas.createText('session', { title: '视频制作方案', content: '第一段：猫咪在窗边抬头。', x: 0, y: 0 })
  await f.canvas.createText('session', { content: '猫咪在窗边抬头。', textRole: 'storyboard', sourceNodeId: plan.node.id })
  const reference = await f.canvas.createImage('session', { sourcePath: 'reference.png', x: 600, y: 0 })
  const context = { headers: {}, signal: new AbortController().signal, progress: async () => {} }
  const media = mediaTools({ media: f.media, session: () => 'session', canvasTarget: async (_session, id, kind, work) => {
    assertMediaTarget((await f.canvas.get('session')).document, id, kind)
    return f.canvas.activity.run('session', [id], 'generating', work)
  } })
  const capabilities = await media('media_get_video_model', { model: 'chosen-video' }, context)
  assert.equal(capabilities.isError, undefined, JSON.stringify(capabilities))
  const generated = await media('media_generate_video', {
    model: 'chosen-video', prompt: plan.node.content, mode: 'image_to_video',
    references: [{ role: 'first_frame', source_path: `.monkeyai/design/canvas/${reference.node.source}` }],
    parameters: { aspect_ratio: '16:9', resolution: '720p', duration_seconds: 6 },
  }, context)
  assert.equal(generated.isError, undefined, JSON.stringify(generated))
  const output = generated.structuredContent as { source_path: string; duration_ms: number }
  const tools = new CanvasTools({ service: f.canvas, session: () => 'session', changed: () => {}, capture: async () => { throw new Error('not used') }, juryChanged: () => {} })
  const imported = await tools.handle('canvas_create_video', { source_path: output.source_path, duration_ms: output.duration_ms, placement_node_id: plan.node.id }, context)
  assert.equal(imported.isError, undefined, JSON.stringify(imported))
  const { document } = await f.canvas.get('session')
  assert.deepEqual(document.nodes.find(node => node.id === plan.node.id), plan.node)
  assert.equal(document.nodes.filter(node => node.type === 'video').length, 1)
  assert.equal(document.nodes.some(node => node.type === 'text' && node.production), false)
  const submissions = f.requests.filter(request => request.path === '/v1/videos/generations')
  assert.equal(submissions.length, 1)
  assert.equal(submissions[0]!.body!.prompt, plan.node.content)
  assert.deepEqual(submissions[0]!.body!.references.map((reference: { role: string }) => reference.role), ['first_frame'])
})

test('canvas video generation binds model, mode, references and parameters without an agent and keeps history', async t => {
  const f = await fixture(t)
  const original = await f.canvas.createVideo('session', { sourcePath: 'original.mp4', x: 12, y: 34, durationMs: 3000, parameters: { model: 'old-model', aspectRatio: '1:1', resolution: '480p' } })
  const result = await f.call({ nodeId: original.node.id, kind: 'video', prompt: '用户原始描述', model: 'chosen-video', mode: 'first_last_to_video', references: [{ role: 'first_frame', source_path: 'reference.png' }, { role: 'last_frame', source_path: 'reference.png' }], parameters: { aspect_ratio: 'adaptive', resolution: '720p', duration_seconds: 6 } })
  assert.equal(result.isError, undefined, JSON.stringify(result))
  assert.deepEqual(f.modelIds, ['chosen-video'])
  assert.deepEqual(f.titleRequests, [{ method: '_monkeyai/session/generate-title', params: { sessionId: 'session', prompt: '用户原始描述', contentOnly: true } }])
  assert.deepEqual(f.requests.find(request => request.path === '/v1/videos/generations')?.body, { model: 'upstream@chosen-video', prompt: '用户原始描述', mode: 'first_last_to_video', params: { aspect_ratio: 'adaptive', resolution: '720p', duration_seconds: 6 }, references: [{ role: 'first_frame', file_id: 'ref-1' }, { role: 'last_frame', file_id: 'ref-2' }] })
  const output = (result.structuredContent as { result: CanvasMediaResponse }).result
  const video = output.document.nodes[0] as VideoCanvasNode
  assert.deepEqual(output.nodeIds, [original.node.id])
  assert.deepEqual([video.x, video.y, video.width, video.height], [12, 34, 640, 360], '自适应按实际成片比例重排，不沿用旧方形占位')
  assert.deepEqual(video.parameters, { model: 'chosen-video', aspectRatio: 'adaptive', resolution: '720p', durationSeconds: 6 })
  assert.equal(video.versions?.[0]?.source, original.node.source)
  assert.equal(video.title, '用户原始描述')
  assert.equal(video.titleSource, 'prompt')
  assert.ok(f.notifications.includes('notifications/monkeyai/canvas/changed'))
})

test('video containers use prompt titles before generation finishes', async t => {
  const f = await fixture(t)
  const first = await f.canvas.createBlankVideo('session', { x: 0, y: 0 })
  const second = await f.canvas.createBlankVideo('session', { x: 500, y: 0 })
  const generateVideo = f.media.generateVideo.bind(f.media)
  let release!: () => void
  const pending = new Promise<void>(resolve => { release = resolve })
  let generatedCount = 0
  let accepted!: () => void
  const bothAccepted = new Promise<void>(resolve => { accepted = resolve })
  f.media.generateVideo = async (...args) => {
    const result = await generateVideo(...args)
    if (++generatedCount === 2) accepted()
    await pending
    return result
  }
  const requests = [
    { nodeId: first.node.id, prompt: '一只橘猫在窗边打盹，镜头缓慢推进' },
    { nodeId: second.node.id, prompt: '海浪拍打礁石。夕阳映红天空' },
  ].map(input => f.call({ ...input, kind: 'video', model: 'chosen-video', mode: 'text_to_video', references: [], parameters: {} }))
  try {
    await bothAccepted
    const { document } = await f.canvas.get('session')
    assert.deepEqual(document.nodes.map(node => node.title), ['一只橘猫在窗边打盹', '海浪拍打礁石'])
    assert.ok(document.nodes.every(node => node.type === 'video' && node.empty && node.titleSource === 'prompt'))
    assert.equal(f.notifications.filter(method => method === 'notifications/monkeyai/canvas/changed').length, 2, '接单后立即通知界面更新两个标题')
  } finally {
    release()
    const results = await Promise.all(requests)
    for (const result of results) assert.equal(result.isError, undefined, JSON.stringify(result))
  }
})

test('canvas generation does not wait for title generation or fail when it rejects', async t => {
  for (const fail of [false, true]) {
    const warning = t.mock.method(console, 'warn', () => {})
    const f = await fixture(t, () => fail ? Promise.reject(new Error('title_unavailable')) : new Promise<void>(() => {}))
    const blank = await f.canvas.createBlankVideo('session', { x: 0, y: 0 })
    const result = await f.call({ nodeId: blank.node.id, kind: 'video', model: 'chosen-video', prompt: '夜景视频', mode: 'text_to_video', references: [], parameters: {} })
    assert.equal(result.isError, undefined, JSON.stringify(result))
    assert.equal(f.titleRequests.length, 1)
    assert.equal(warning.mock.callCount(), fail ? 1 : 0)
    warning.mock.restore()
  }
})

test('canvas video generation fits a 1:1 selection into the container', async t => {
  const f = await fixture(t)
  const blank = await f.canvas.createBlankVideo('session', { x: 10, y: 20, width: 640, height: 360 })
  const result = await f.call({ nodeId: blank.node.id, kind: 'video', model: 'chosen-video', prompt: '方视频', mode: 'text_to_video', references: [], parameters: { aspect_ratio: '1:1', resolution: '720p', duration_seconds: 6 } })
  assert.equal(result.isError, undefined, JSON.stringify(result))
  const video = (result.structuredContent as { result: CanvasMediaResponse }).result.document.nodes[0] as VideoCanvasNode
  assert.equal(video.parameters?.aspectRatio, '1:1')
  assert.deepEqual([video.x, video.y, video.width, video.height], [90, -40, 480, 480])
})

test('video titles follow prompt changes until manually renamed, including default-looking names', async t => {
  const f = await fixture(t)
  const blank = await f.canvas.createBlankVideo('session', { x: 0, y: 0 })
  const input = { nodeId: blank.node.id, kind: 'video', model: 'chosen-video', mode: 'text_to_video', references: [], parameters: {} }
  const generate = async (prompt: string) => {
    const result = await f.call({ ...input, prompt })
    assert.equal(result.isError, undefined, JSON.stringify(result))
    return (result.structuredContent as { result: CanvasMediaResponse }).result.document.nodes[0] as VideoCanvasNode
  }
  const first = await generate('  一只橘猫在窗边打盹，阳光洒在毛发上。镜头缓慢推进。')
  assert.equal(first.title, '一只橘猫在窗边打盹')
  assert.equal(first.titleSource, 'prompt')
  const second = await generate('海浪拍打礁石\n航拍镜头')
  assert.equal(second.title, '海浪拍打礁石')
  assert.equal(second.titleSource, 'prompt')
  for (const title of ['我的作品', '视频容器']) {
    await f.canvas.apply('session', { type: 'node.update', nodeId: blank.node.id, patch: { type: 'video', title } })
    const renamed = await generate('新的内容描述')
    assert.equal(renamed.title, title)
    assert.equal(renamed.titleSource, 'user')
  }
})

test('video title extraction is bounded without splitting graphemes and preserves legacy custom titles', async t => {
  const f = await fixture(t)
  const blank = await f.canvas.createBlankVideo('session', { x: 0, y: 0 })
  const input = { nodeId: blank.node.id, kind: 'video', model: 'chosen-video', mode: 'text_to_video', references: [], parameters: {} }
  const result = await f.call({ ...input, prompt: '👨‍👩‍👧‍👦'.repeat(40) })
  assert.equal(result.isError, undefined, JSON.stringify(result))
  const video = (result.structuredContent as { result: CanvasMediaResponse }).result.document.nodes[0] as VideoCanvasNode
  assert.equal(video.title, `${'👨‍👩‍👧‍👦'.repeat(31)}…`)
  const legacy = await f.canvas.createBlankVideo('session', { x: 0, y: 0 })
  await f.canvas.apply('session', { type: 'node.batch', operations: [
    { type: 'node.delete', nodeId: legacy.node.id },
    { type: 'node.create', node: { ...legacy.node, title: '旧版自定义名称' } },
  ] })
  const preserved = await f.call({ ...input, nodeId: legacy.node.id, prompt: '新的描述' })
  assert.equal(preserved.isError, undefined, JSON.stringify(preserved))
  const legacyVideo = (preserved.structuredContent as { result: CanvasMediaResponse }).result.document.nodes.find(node => node.id === legacy.node.id)
  assert.equal(legacyVideo?.title, '旧版自定义名称')
})

test('video generation preserves a rename made while waiting and leaves titles unchanged on failure', async t => {
  const f = await fixture(t)
  const blank = await f.canvas.createBlankVideo('session', { x: 0, y: 0 })
  const generateVideo = f.media.generateVideo.bind(f.media)
  f.media.generateVideo = async (...args) => {
    const generated = await generateVideo(...args)
    await f.canvas.apply('session', { type: 'node.update', nodeId: blank.node.id, patch: { type: 'video', title: '等待期间手动命名' } })
    return generated
  }
  const input = { nodeId: blank.node.id, kind: 'video', model: 'chosen-video', mode: 'text_to_video', references: [], parameters: {} }
  const result = await f.call({ ...input, prompt: '提示词自动名称' })
  assert.equal(result.isError, undefined, JSON.stringify(result))
  const video = (result.structuredContent as { result: CanvasMediaResponse }).result.document.nodes[0] as VideoCanvasNode
  assert.equal(video.title, '等待期间手动命名')
  assert.equal(video.titleSource, 'user')
  const failed = await f.call({ ...input, prompt: '不应该写入的名称', model: 'missing-model' })
  assert.equal(failed.isError, true)
  assert.deepEqual((await f.canvas.get('session')).document.nodes, [video])
})

test('canvas video generation rejects absent or unknown models and never falls back', async t => {
  const f = await fixture(t)
  const blank = await f.canvas.createBlankVideo('session', { x: 0, y: 0 })
  for (const model of [undefined, 'missing-model']) {
    const result = await f.call({ nodeId: blank.node.id, kind: 'video', prompt: '原文', model, mode: 'text_to_video', references: [], parameters: {} })
    assert.equal(result.isError, true)
  }
  assert.deepEqual(f.modelIds, ['missing-model'])
  assert.equal(f.requests.length, 0)
  assert.deepEqual((await f.canvas.get('session')).document.nodes, [blank.node])
})

test('canvas text video uses explicit empty references and invalid parameters do not change the node', async t => {
  const f = await fixture(t)
  const blank = await f.canvas.createBlankVideo('session', { x: 0, y: 0 })
  const input = { nodeId: blank.node.id, kind: 'video', model: 'chosen-video', prompt: '原文', mode: 'text_to_video', references: [] }
  const invalid = await f.call({ ...input, parameters: { duration_seconds: 99 } })
  assert.equal(invalid.isError, true)
  assert.equal(f.requests.length, 0)
  const result = await f.call({ ...input, parameters: { aspect_ratio: '16:9', resolution: '720p', duration_seconds: 6 } })
  assert.equal(result.isError, undefined)
  assert.equal(f.requests.some(request => request.path.endsWith('/inputs')), false)
  assert.equal(f.requests[0]?.body?.mode, 'text_to_video')
})

test('canvas image generation rejects unsupported quality combinations instead of downgrading user choices', async t => {
  const f = await fixture(t)
  const blank = await f.canvas.createBlankImage('session', { x: 0, y: 0 })
  const result = await f.call({ kind: 'image', nodeId: blank.node.id, prompt: '原文', parameters: { aspect_ratio: '1:1', quality: '2K', count: 1 } })
  assert.equal(result.isError, true)
  assert.match(JSON.stringify(result.content), /unsupported_media_parameter_combination/)
  assert.equal(f.requests.length, 0)
})

test('canvas image generation and editing bind user parameters without an agent', async t => {
  const f = await fixture(t)
  const blank = await f.canvas.createBlankImage('session', { x: 0, y: 0 })
  const input = { kind: 'image', nodeId: blank.node.id, prompt: '用户原始图片描述', parameters: { aspect_ratio: '9:16', quality: '2K', count: 1 } }
  const generated = await f.call(input)
  assert.equal(generated.isError, undefined, JSON.stringify(generated))
  assert.deepEqual((generated.structuredContent as { result: CanvasMediaResponse }).result.nodeIds, [blank.node.id])
  const edited = await f.call(input)
  assert.equal(edited.isError, undefined, JSON.stringify(edited))
  assert.deepEqual(f.titleRequests, Array.from({ length: 2 }, () => ({ method: '_monkeyai/session/generate-title', params: { sessionId: 'session', prompt: input.prompt } })))
  const output = (edited.structuredContent as { result: CanvasMediaResponse }).result
  assert.equal(output.document.nodes.length, 2, '编辑保留原图并创建旁置结果')
  assert.notEqual(output.nodeIds[0], blank.node.id)
  for (const path of ['/v1/images/generations', '/v1/images/edits']) {
    const body = f.requests.find(request => request.path === path)?.body
    assert.equal(body?.prompt, input.prompt)
    assert.deepEqual({ aspect_ratio: body?.aspect_ratio, quality: body?.quality, count: body?.count }, input.parameters)
  }
})
