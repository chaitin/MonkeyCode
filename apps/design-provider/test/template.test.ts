import { test, type TestContext } from 'node:test'
import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { mkdtempSync, readFileSync, rmSync, symlinkSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { DesignTaskSelection } from '@monkeyai/protocol'
import { prepareDesignTemplate } from '../src/task/template.ts'
import { initializeDesignTask } from '../src/task/task.ts'
import { startDesign } from './harness.ts'

const selection: DesignTaskSelection = { designType: 'prototype', designTypeSource: 'user', templateRef: { kind: 'template', id: 'demo', version: 'snapshot-1', digest: `sha256:${'a'.repeat(64)}` }, designSystemRef: null, mediaModelId: null }
const hash = (data: string) => createHash('sha256').update(data).digest('hex')

function zip(files: Record<string, string>): Buffer {
  const locals: Buffer[] = [], centrals: Buffer[] = []
  let offset = 0
  for (const [path, text] of Object.entries(files)) {
    const name = Buffer.from(path), data = Buffer.from(text)
    const local = Buffer.alloc(30), central = Buffer.alloc(46)
    local.writeUInt32LE(0x04034b50)
    local.writeUInt32LE(data.length, 18)
    local.writeUInt32LE(data.length, 22)
    local.writeUInt16LE(name.length, 26)
    central.writeUInt32LE(0x02014b50)
    central.writeUInt32LE(data.length, 20)
    central.writeUInt32LE(data.length, 24)
    central.writeUInt16LE(name.length, 28)
    central.writeUInt32LE(offset, 42)
    locals.push(local, name, data)
    centrals.push(central, name)
    offset += local.length + name.length + data.length
  }
  const table = Buffer.concat(centrals), end = Buffer.alloc(22)
  end.writeUInt32LE(0x06054b50)
  end.writeUInt16LE(Object.keys(files).length, 10)
  end.writeUInt32LE(table.length, 12)
  end.writeUInt32LE(offset, 16)
  return Buffer.concat([...locals, table, end])
}

function fixture(t: TestContext, files: Record<string, string>, overrides: Record<string, unknown> = {}, archive = zip(Object.fromEntries(Object.entries(files).map(([name, data]) => [`catalog-template-demo/${name}`, data])))) {
  const cwd = mkdtempSync(join(tmpdir(), 'design-template-'))
  t.after(() => rmSync(cwd, { recursive: true, force: true }))
  const detail = { id: 'demo', asset_snapshot_id: 'snapshot-1', content_digest: 'a'.repeat(64), downloadable: true, download_url: '/openapi/v1/catalog/templates/demo/download', files: Object.entries(files).map(([path, text]) => ({ path, size: Buffer.byteLength(text), sha256: hash(text) })), ...overrides }
  const calls: string[] = []
  const fetcher: typeof fetch = async (url, init) => {
    calls.push(String(url))
    assert.equal(init?.redirect, 'error')
    return String(url).endsWith('/download') ? new Response(new Uint8Array(archive)) : Response.json({ code: 0, data: detail })
  }
  return { cwd, calls, fetcher }
}

for (const skillName of ['SKILL.md', 'skill.md', undefined]) {
  test(`downloads resources and builds task context with ${skillName ?? 'no skill'}`, async t => {
    const files: Record<string, string> = { 'index.html': '<h1>Template</h1>', 'assets/style.css': 'body{color:red}' }
    if (skillName) files[skillName] = '# Use these resources'
    const f = fixture(t, files)
    const prepared = await prepareDesignTemplate(f.cwd, selection, f.fetcher)
    assert.ok(prepared)
    assert.match(prepared.path, /^\.ohmyagent\/design\/templates\//)
    assert.deepEqual(prepared.skillPaths, skillName ? [skillName] : [])
    assert.equal(readFileSync(join(f.cwd, prepared.path, 'index.html'), 'utf8'), files['index.html'])
    const state = initializeDesignTask(f.cwd, 'test-session', selection, undefined, prepared)
    const rule = readFileSync(join(f.cwd, state.localDesignPath, 'DESIGN_TASK.md'), 'utf8')
    assert.ok(rule.includes(prepared.path))
    assert.match(rule, /canvas_commit_html/)
    assert.match(rule, /missing skill is not an error/)
    const context = JSON.parse(readFileSync(join(f.cwd, state.localDesignPath, 'design-context.json'), 'utf8'))
    assert.deepEqual(context.templateResources, prepared)
    assert.equal(f.calls.length, 2)
  })
}

test('selected PPTX template downloads its bundle and requires a presentation output', async t => {
  const f = fixture(t, { 'skill.md': '# Slide layouts', 'assets/background.svg': '<svg/>', 'slides.pptx': 'presentation' })
  const deck = { ...selection, designType: 'slide_deck' as const, initialArtifactType: 'pptx' }
  const prepared = await prepareDesignTemplate(f.cwd, deck, f.fetcher)
  assert.ok(prepared)
  assert.deepEqual(prepared.skillPaths, ['skill.md'])
  assert.equal(readFileSync(join(f.cwd, prepared.path, 'slides.pptx'), 'utf8'), 'presentation')
  const state = initializeDesignTask(f.cwd, 'deck-session', deck, undefined, prepared)
  const rule = readFileSync(join(f.cwd, state.localDesignPath, 'DESIGN_TASK.md'), 'utf8')
  assert.match(rule, /load the `ppt-designer` skill with Skill/)
  assert.match(rule, /canvas_create_image/)
  assert.match(rule, /Do not ask the user to approve a sample that is not visible/)
  assert.match(rule, /template does not replace/)
  assert.match(rule, /real \.pptx file/)
  assert.match(rule, /bundled slide layouts and assets/)
  assert.match(rule, /one HTML slide preview per PPTX page/)
  assert.match(rule, /slide_index/)
  assert.match(rule, /starting at 1 for the cover/)
  assert.match(rule, /supplementary approximations/)
  assert.doesNotMatch(rule, /Create HTML nodes with/)
  assert.equal(f.calls.length, 2)
})

test('image generation task skips the design workflow', t => {
  const cwd = mkdtempSync(join(tmpdir(), 'design-image-'))
  t.after(() => rmSync(cwd, { recursive: true, force: true }))
  const state = initializeDesignTask(cwd, 'image-session', {
    designType: 'image',
    designTypeSource: 'user',
    initialArtifactType: 'image',
    templateRef: null,
    designSystemRef: null,
    mediaModelId: null,
  })
  const rule = readFileSync(join(cwd, state.localDesignPath, 'DESIGN_TASK.md'), 'utf8')
  assert.match(rule, /initial artifact `image`/)
  assert.match(rule, /direct image generation/)
  assert.match(rule, /Load the `image-generation` skill/)
  assert.match(rule, /Do not load `canvas-workflow`/)
})

test('poster task does not receive conflicting direct-image instructions', t => {
  const cwd = mkdtempSync(join(tmpdir(), 'design-poster-'))
  t.after(() => rmSync(cwd, { recursive: true, force: true }))
  const state = initializeDesignTask(cwd, 'poster-session', {
    designType: 'image',
    designTypeSource: 'user',
    initialArtifactType: 'poster',
    templateRef: null,
    designSystemRef: null,
    mediaModelId: null,
  })
  const rule = readFileSync(join(cwd, state.localDesignPath, 'DESIGN_TASK.md'), 'utf8')
  assert.match(rule, /initial `poster` task.*load the `canvas-workflow` skill.*select its `poster` route/s)
  assert.match(rule, /independent image background plus a same-position, same-size transparent HTML text overlay/)
  assert.doesNotMatch(rule, /direct image generation/)
  assert.doesNotMatch(rule, /do not run poster layering/i)
})

test('unselected templates and image tasks never download', async () => {
  const fetcher: typeof fetch = async () => { throw new Error('unexpected request') }
  assert.equal(await prepareDesignTemplate('', undefined, fetcher), undefined)
  assert.equal(await prepareDesignTemplate('', { ...selection, templateRef: null }, fetcher), undefined)
  assert.equal(await prepareDesignTemplate('', { ...selection, designType: 'slide_deck', templateRef: null }, fetcher), undefined)
  assert.equal(await prepareDesignTemplate('', { ...selection, designType: 'image' }, fetcher), undefined)
})

test('rejects stale references and external URLs', async t => {
  for (const overrides of [{ asset_snapshot_id: 'new' }, { content_digest: 'b'.repeat(64) }, { download_url: 'https://untrusted.example/download' }]) {
    const f = fixture(t, { 'index.html': 'x' }, overrides)
    await assert.rejects(prepareDesignTemplate(f.cwd, selection, f.fetcher))
  }
})

test('uses downloaded files when the catalog manifest predates bundled font changes', async t => {
  const f = fixture(t, { 'example.html': '<html>original</html>', 'SKILL.md': '# Instructions' }, { files: [{ path: 'example.html', size: 1, sha256: '0'.repeat(64) }] }, zip({
    'catalog-template-demo/example.html': '<html><link href="__catalog_fonts/fonts.css"></html>',
    'catalog-template-demo/SKILL.md': '# Instructions',
    'catalog-template-demo/__catalog_fonts/fonts.css': '/* bundled */',
  }))
  const prepared = await prepareDesignTemplate(f.cwd, selection, f.fetcher)
  assert.ok(prepared)
  assert.equal(readFileSync(join(f.cwd, prepared.path, 'example.html'), 'utf8'), '<html><link href="__catalog_fonts/fonts.css"></html>')
  assert.deepEqual(prepared.skillPaths, ['SKILL.md'])
  assert.ok(prepared.files.includes('__catalog_fonts/fonts.css'))
})

test('downloads templates without a file manifest', async t => {
  const f = fixture(t, { 'index.html': 'downloaded' }, { files: [] })
  const prepared = await prepareDesignTemplate(f.cwd, selection, f.fetcher)
  assert.equal(readFileSync(join(f.cwd, prepared!.path, 'index.html'), 'utf8'), 'downloaded')
})

test('rejects traversal, absolute paths and case collisions', async t => {
  for (const files of [{ '../escape': 'x' }, { '/escape': 'x' }, { 'a\\b': 'x' }, { 'A.html': 'x', 'a.html': 'x' }] as Record<string, string>[]) {
    const f = fixture(t, files)
    await assert.rejects(prepareDesignTemplate(f.cwd, selection, f.fetcher))
  }
})

test('rejects symlink cache parents', async t => {
  const f = fixture(t, { 'index.html': 'x' })
  symlinkSync(tmpdir(), join(f.cwd, '.ohmyagent'))
  await assert.rejects(prepareDesignTemplate(f.cwd, selection, f.fetcher), /本地普通目录/)
})

test('accepts flat archives and extra server-bundled fonts', async t => {
  const f = fixture(t, { 'index.html': 'x' }, {}, zip({ 'index.html': 'x', '__catalog_fonts/fonts.css': '/* fonts */' }))
  const result = await prepareDesignTemplate(f.cwd, selection, f.fetcher)
  assert.ok(result?.files.includes('__catalog_fonts/fonts.css'))
})

test('download failures do not silently become blank designs', async t => {
  const f = fixture(t, { 'index.html': 'x' })
  await assert.rejects(prepareDesignTemplate(f.cwd, selection, async () => new Response('', { status: 503 })), /HTTP 503/)
  await assert.rejects(prepareDesignTemplate(f.cwd, selection, async () => new Response('x', { headers: { 'content-length': '999999999' } })), /大小限制/)
})

test('session creation downloads selected template before injecting task rules', async t => {
  const f = fixture(t, { 'index.html': '<h1>Selected template</h1>' })
  const runtime = await startDesign(t, { fetch: f.fetcher })
  const client = runtime.client('template-ui')
  await client.init()
  const id = await client.newSession({ capabilities: { design: selection } })
  const page = await client.agent.request('_monkeyai/session/messages', { sessionId: id }) as { session: { capabilities: { design: { localDesignPath: string } } } }
  const path = join(runtime.workspace, page.session.capabilities.design.localDesignPath)
  const context = JSON.parse(readFileSync(join(path, 'design-context.json'), 'utf8'))
  assert.equal(readFileSync(join(runtime.workspace, context.templateResources.path, 'index.html'), 'utf8'), '<h1>Selected template</h1>')
  assert.match(readFileSync(join(path, 'DESIGN_TASK.md'), 'utf8'), /Downloaded template resources/)
  assert.match(readFileSync(join(path, 'DESIGN_TASK.md'), 'utf8'), /web prototype task, not a poster/)
  assert.equal(f.calls.length, 2)
})

test('session creation prepares selected PPTX template before the first turn', async t => {
  const f = fixture(t, { 'skill.md': '# Use slides', 'slides.pptx': 'deck' })
  const runtime = await startDesign(t, { fetch: f.fetcher })
  const client = runtime.client('deck-template-ui')
  await client.init()
  const id = await client.newSession({ capabilities: { design: { ...selection, designType: 'slide_deck', initialArtifactType: 'pptx' } } })
  const page = await client.agent.request('_monkeyai/session/messages', { sessionId: id }) as { session: { capabilities: { design: { localDesignPath: string } } } }
  const path = join(runtime.workspace, page.session.capabilities.design.localDesignPath)
  const context = JSON.parse(readFileSync(join(path, 'design-context.json'), 'utf8'))
  assert.equal(readFileSync(join(runtime.workspace, context.templateResources.path, 'slides.pptx'), 'utf8'), 'deck')
  assert.match(readFileSync(join(path, 'DESIGN_TASK.md'), 'utf8'), /Save the finished presentation as a \.pptx file/)
  assert.match(readFileSync(join(path, 'DESIGN_TASK.md'), 'utf8'), /full PPTX workflow regardless of the initial workspace type; do not treat it as a poster/)
  assert.equal(f.calls.length, 2)
})

test('a template that changed since it was chosen fails session creation with its reason', async t => {
  const f = fixture(t, { 'index.html': 'x' }, { asset_snapshot_id: 'newer' })
  const runtime = await startDesign(t, { fetch: f.fetcher })
  const client = runtime.client('stale-template-ui')
  await client.init()
  await assert.rejects(client.newSession({ capabilities: { design: selection } }), (error: { data?: { reason?: string } }) => /模板版本已变化/.test(String(error.data?.reason)))
})
