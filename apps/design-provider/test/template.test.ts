import { test, type TestContext } from 'node:test'
import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { mkdtempSync, readFileSync, rmSync, symlinkSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, isAbsolute } from 'node:path'
import { execFileSync } from 'node:child_process'
import type { DesignCatalogItem, DesignResourceRef, DesignTaskSelection } from '@monkeyai/protocol'
import { prepareDesignTemplate } from '../src/task/template.ts'
import { initializeDesignTask } from '../src/task/task.ts'
import type { DesignResourceClient } from '../src/catalog/resource-client.ts'
import { createFixtureResources } from './resource-fixtures.ts'
import { startDesign } from './harness.ts'

const selection: DesignTaskSelection = { designType: 'prototype', designTypeSource: 'user', templateRef: { kind: 'template', id: 'demo', version: 'release:rel-1', digest: `sha256:${'a'.repeat(64)}` }, designSystemRef: null, mediaModelId: null }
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

interface FixtureOptions {
  overrides?: Record<string, unknown>
  archive?: Buffer
  /** 响应 ETag；null 表示缺失 */
  etag?: string | null
  failDownload?: 'status' | 'huge'
}

function tempCwd(t: TestContext): string {
  const cwd = mkdtempSync(join(tmpdir(), 'design-template-'))
  t.after(() => rmSync(cwd, { recursive: true, force: true }))
  return cwd
}

function fixture(t: TestContext, files: Record<string, string>, options: FixtureOptions = {}) {
  const cwd = tempCwd(t)
  const archive = options.archive ?? zip(Object.fromEntries(Object.entries(files).map(([name, data]) => [`catalog-template-demo/${name}`, data])))
  const detail = {
    id: 'demo', asset_snapshot_id: 'release:rel-1', content_digest: `sha256:${'a'.repeat(64)}`, downloadable: true,
    files: Object.entries(files).map(([path, text]) => ({ path, size: Buffer.byteLength(text), sha256: `sha256:${hash(text)}` })),
    ...options.overrides,
  }
  const calls: string[] = []
  const base = createFixtureResources()
  const client: DesignResourceClient = {
    ...base,
    async detail(_source, kind, id, digest) {
      calls.push('detail')
      if (kind !== 'template' || id !== 'demo') throw new Error('resource_not_found')
      const digestOf = typeof detail.content_digest === 'string' && detail.content_digest.startsWith('sha256:') ? detail.content_digest : `sha256:${detail.content_digest}`
      if (digest && digest !== `sha256:${'a'.repeat(64)}`) throw new Error('resource_version_mismatch')
      return { ...detail, content_digest: digestOf, ref: { kind: 'template', id: 'demo', version: 'release:rel-1', digest: digestOf } } as unknown as DesignCatalogItem
    },
    async download() {
      calls.push('download')
      if (options.failDownload === 'status') throw new Error('模板下载失败：HTTP 503')
      if (options.failDownload === 'huge') throw new Error('模板下载超过大小限制')
      if (options.overrides?.download_url === 'https://untrusted.example/download') throw new Error('模板下载地址不受信任')
      const etag = options.etag === undefined ? createHash('sha256').update(archive).digest('hex') : options.etag
      return { bytes: archive.buffer.slice(archive.byteOffset, archive.byteOffset + archive.byteLength) as ArrayBuffer, ...(etag ? { etag } : {}) }
    },
  }
  return { cwd, calls, client }
}

for (const skillName of ['SKILL.md', 'skill.md', undefined]) {
  test(`downloads resources and builds task context with ${skillName ?? 'no skill'}`, async t => {
    const files: Record<string, string> = { 'index.html': '<h1>Template</h1>', 'assets/style.css': 'body{color:red}' }
    if (skillName) files[skillName] = '# Use these resources'
    const f = fixture(t, files)
    const prepared = await prepareDesignTemplate(f.cwd, selection, f.client)
    assert.ok(prepared)
    assert.equal(readFileSync(join(f.cwd, prepared.path, 'index.html'), 'utf8'), '<h1>Template</h1>')
    assert.deepEqual(prepared.skillPaths, skillName ? [skillName] : [])
    assert.deepEqual(f.calls, ['detail', 'download'])
  })
}

test('模板说明引用原工作区绝对路径，切换目录后仍可读取', async t => {
  const f = fixture(t, { 'index.html': '<h1>Original template</h1>' })
  const template = await prepareDesignTemplate(f.cwd, selection, f.client)
  assert.ok(template)
  const state = await initializeDesignTask(f.cwd, 'template-worktree', selection, undefined, template, f.client)
  const task = readFileSync(join(f.cwd, state.localDesignPath, 'DESIGN_TASK.md'), 'utf8')
  const source = JSON.parse(task.match(/Source directory: ("[^\n]+")./)![1]!) as string
  assert.ok(isAbsolute(source))
  const output = execFileSync(process.execPath, ['-e', 'process.stdout.write(require("node:fs").readFileSync(process.argv[1]))', join(source, 'index.html')], { cwd: tempCwd(t), encoding: 'utf8' })
  assert.equal(output, '<h1>Original template</h1>')
  assert.deepEqual(f.calls, ['detail', 'download'])
})

test('image tasks reuse the shared workflow and review unless explicitly skipped', async t => {
  const cwd = tempCwd(t)
  const state = await initializeDesignTask(cwd, 'image-session', {
    designType: 'image',
    designTypeSource: 'user',
    initialArtifactType: 'image',
    templateRef: null,
    designSystemRef: null,
    mediaModelId: null,
  })
  const rule = readFileSync(join(cwd, state.localDesignPath, 'DESIGN_TASK.md'), 'utf8')
  assert.match(rule, /initial artifact `image`/)
  assert.match(rule, /load `canvas-workflow`, choose `poster` for posters, `greeting-card` for greeting cards, and fallback `image`/)
  assert.match(rule, /Only an explicit request to skip.*quick `image-generation` skill/)
  assert.match(rule, /delivery mode is unspecified, ask once with AskUserQuestion: 这次生成可编辑图，还是整图生成？/)
  assert.match(rule, /Reuse an existing answer; never infer no editing from silence/)
  assert.match(rule, /Confirm an unknown or ambiguous subject before creation/)
  assert.match(rule, /explicitly needs no editable layers.*still run the full review.*without external skill search or adaptation/)
  assert.match(rule, /this is not a request to skip review/)
  assert.doesNotMatch(rule, /Do not load `canvas-workflow`/)
  assert.doesNotMatch(rule, /^- Create HTML nodes with/m)
  assert.match(rule, /Flat output is an image node without an unnecessary HTML wrapper/)
})

test('poster task does not receive conflicting direct-image instructions', async t => {
  const cwd = tempCwd(t)
  const state = await initializeDesignTask(cwd, 'poster-session', {
    designType: 'image',
    designTypeSource: 'user',
    initialArtifactType: 'poster',
    templateRef: null,
    designSystemRef: null,
    mediaModelId: null,
  })
  const rule = readFileSync(join(cwd, state.localDesignPath, 'DESIGN_TASK.md'), 'utf8')
  assert.match(rule, /static image request, including an initial `poster`, banner or cover.*load `canvas-workflow`.*select `poster` for posters.*`greeting-card` for greeting cards/s)
  assert.match(rule, /Layered output retains only the elements the user actually needs to edit/)
  assert.match(rule, /Load `html-design` only when the chosen production method needs editable text.*independent background.*transparent text layer/)
  assert.doesNotMatch(rule, /direct image generation/)
  assert.doesNotMatch(rule, /do not run poster layering/i)
})

test('unselected templates and image tasks never download', async () => {
  const client = createFixtureResources()
  let called = false
  const tracked: DesignResourceClient = { ...client, detail: async () => { called = true; throw new Error('unexpected') }, download: async () => { called = true; throw new Error('unexpected') } }
  assert.equal(await prepareDesignTemplate('', undefined, tracked), undefined)
  assert.equal(await prepareDesignTemplate('', { ...selection, templateRef: null }, tracked), undefined)
  assert.equal(await prepareDesignTemplate('', { ...selection, designType: 'slide_deck', templateRef: null }, tracked), undefined)
  assert.equal(await prepareDesignTemplate('', { ...selection, designType: 'image' }, tracked), undefined)
  assert.equal(called, false)
})

test('rejects stale references and untrusted download URLs', async t => {
  const stale = fixture(t, { 'index.html': 'x' }, { overrides: { content_digest: 'b'.repeat(64) } })
  await assert.rejects(prepareDesignTemplate(stale.cwd, selection, stale.client), /模板版本已变化/)
  const untrusted = fixture(t, { 'index.html': 'x' }, { overrides: { download_url: 'https://untrusted.example/download' } })
  await assert.rejects(prepareDesignTemplate(untrusted.cwd, selection, untrusted.client), /不受信任/)
  const missing = fixture(t, { 'index.html': 'x' }, { overrides: { downloadable: false } })
  await assert.rejects(prepareDesignTemplate(missing.cwd, selection, missing.client), /没有可下载/)
})

test('uses downloaded files when the catalog manifest predates bundled font changes', async t => {
  const f = fixture(t, { 'example.html': '<html>original</html>', 'SKILL.md': '# Instructions' }, {
    overrides: { files: [{ path: 'example.html', size: 1, sha256: `sha256:${'0'.repeat(64)}` }] },
    archive: zip({
      'catalog-template-demo/example.html': '<html><link href="__catalog_fonts/fonts.css"></html>',
      'catalog-template-demo/SKILL.md': '# Instructions',
      'catalog-template-demo/__catalog_fonts/fonts.css': '/* bundled */',
    }),
  })
  // 清单只覆盖 example.html，且大小/摘要不符：逐文件校验必须拒绝，不能把不一致包写入工作区。
  await assert.rejects(prepareDesignTemplate(f.cwd, selection, f.client), /摘要不一致/)
})

test('downloads templates without a file manifest', async t => {
  const f = fixture(t, { 'index.html': 'downloaded' }, { overrides: { files: [] } })
  const prepared = await prepareDesignTemplate(f.cwd, selection, f.client)
  assert.equal(readFileSync(join(f.cwd, prepared!.path, 'index.html'), 'utf8'), 'downloaded')
})

test('rejects traversal, absolute paths and case collisions', async t => {
  for (const files of [{ '../escape': 'x' }, { '/escape': 'x' }, { 'a\\b': 'x' }, { 'A.html': 'x', 'a.html': 'x' }] as Record<string, string>[]) {
    const f = fixture(t, files)
    await assert.rejects(prepareDesignTemplate(f.cwd, selection, f.client))
  }
})

test('rejects symlink cache parents', async t => {
  const cwd = tempCwd(t)
  const f = fixture(t, { 'index.html': 'x' })
  symlinkSync(tmpdir(), join(cwd, '.ohmyagent'))
  await assert.rejects(prepareDesignTemplate(cwd, selection, f.client), /本地普通目录/)
})

test('accepts flat archives and extra server-bundled fonts', async t => {
  const f = fixture(t, { 'index.html': 'x' }, { archive: zip({ 'index.html': 'x', '__catalog_fonts/fonts.css': '/* fonts */' }) })
  const result = await prepareDesignTemplate(f.cwd, selection, f.client)
  assert.ok(result?.files.includes('__catalog_fonts/fonts.css'))
})

test('container ETag mismatch and download failures do not silently become blank designs', async t => {
  const mismatch = fixture(t, { 'index.html': 'x' }, { etag: 'f'.repeat(64) })
  await assert.rejects(prepareDesignTemplate(mismatch.cwd, selection, mismatch.client), /摘要不一致/)
  const noEtag = fixture(t, { 'index.html': 'x' }, { etag: null })
  assert.ok(await prepareDesignTemplate(noEtag.cwd, selection, noEtag.client), 'missing ETag skips only the container check')
  const failed = fixture(t, { 'index.html': 'x' }, { failDownload: 'status' })
  await assert.rejects(prepareDesignTemplate(failed.cwd, selection, failed.client), /HTTP 503/)
  const huge = fixture(t, { 'index.html': 'x' }, { failDownload: 'huge' })
  await assert.rejects(prepareDesignTemplate(huge.cwd, selection, huge.client), /大小限制/)
})

test('session creation downloads selected template before injecting task rules', async t => {
  const f = fixture(t, { 'index.html': '<h1>Selected template</h1>' })
  const runtime = await startDesign(t, { resources: f.client })
  const client = runtime.client('template-ui')
  await client.init()
  const id = await client.newSession({ capabilities: { design: selection } })
  const page = await client.agent.request('_monkeyai/session/messages', { sessionId: id }) as { session: { capabilities: { design: { localDesignPath: string } } } }
  const path = join(runtime.workspace, page.session.capabilities.design.localDesignPath)
  const context = JSON.parse(readFileSync(join(path, 'design-context.json'), 'utf8'))
  assert.equal(readFileSync(join(runtime.workspace, context.templateResources.path, 'index.html'), 'utf8'), '<h1>Selected template</h1>')
  assert.match(readFileSync(join(path, 'DESIGN_TASK.md'), 'utf8'), /Downloaded template resources/)
  assert.match(readFileSync(join(path, 'DESIGN_TASK.md'), 'utf8'), /web prototype task, not a poster/)
  assert.deepEqual(f.calls, ['detail', 'download'])
})

test('session creation prepares selected PPTX template before the first turn', async t => {
  const f = fixture(t, { 'skill.md': '# Use slides', 'slides.pptx': 'deck' })
  const runtime = await startDesign(t, { resources: f.client })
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
  const f = fixture(t, { 'index.html': 'x' }, { overrides: { content_digest: 'b'.repeat(64) } })
  const runtime = await startDesign(t, { resources: f.client })
  const client = runtime.client('stale-template-ui')
  await client.init()
  await assert.rejects(client.newSession({ capabilities: { design: selection } }), (error: { data?: { reason?: string } }) => /模板版本已变化/.test(String(error.data?.reason)))
})

export type { DesignResourceRef }
