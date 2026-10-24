import { test, type TestContext } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { materializeDesignSystem, materializeVisualStyle } from './design-resources.ts'
import { initializeDesignTask } from '../task/task.ts'
import { createFixtureResources, designSystemRef, storedZip, styleRef as fixtureStyleRef } from '../../test/resource-fixtures.ts'

const resources = createFixtureResources()

const temporary = (t: TestContext) => {
  const directory = mkdtempSync(join(tmpdir(), 'monkeyai-design-resources-'))
  t.after(() => rmSync(directory, { recursive: true, force: true }))
  return directory
}

test('selected visual style is materialized as a binding workspace contract', async t => {
  const root = temporary(t)
  const ref = fixtureStyleRef('prototype-swiss-minimal')
  const resource = await materializeVisualStyle(root, ref, resources)
  assert.match(resource.path, /^resources\/styles\/prototype-swiss-minimal_[a-f0-9]{24}$/)
  const guide = readFileSync(join(root, resource.path, 'STYLE.md'), 'utf8')
  assert.match(guide, /Selected Visual Style: Swiss minimal/)
  assert.match(guide, /Precise grid, red geometric accents, and disciplined whitespace/)
  assert.match(guide, /project's `DESIGN\.md`/)
  const manifest = JSON.parse(readFileSync(join(root, resource.path, 'resource.json'), 'utf8'))
  assert.equal(manifest.catalog_id, ref.id)
  assert.equal(manifest.content_digest, ref.digest)
  await assert.rejects(materializeVisualStyle(root, { ...ref, digest: `sha256:${'0'.repeat(64)}` }, resources), /catalog_or_has_changed/)
})

test('selected design system materializes the remote package', async t => {
  const root = temporary(t)
  const ref = designSystemRef('apple')
  const resource = await materializeDesignSystem(root, ref, resources)
  assert.deepEqual(resource.files.sort(), ['DESIGN.md', 'components.html', 'tokens.css'])
  assert.match(readFileSync(join(root, resource.path, 'DESIGN.md'), 'utf8'), /Apple/i)
  assert.match(readFileSync(join(root, resource.path, 'tokens.css'), 'utf8'), /:root/)
  assert.match(readFileSync(join(root, resource.path, 'components.html'), 'utf8'), /<html/i)
  await assert.rejects(materializeDesignSystem(root, { ...ref, digest: `sha256:${'0'.repeat(64)}` }, resources), /catalog_or_has_changed/)
})

test('design system packages published under design-system-<id>/ are flattened', async t => {
  const root = temporary(t)
  const ref = designSystemRef('apple')
  // 上游（design-prompt）的包统一包一层 design-system-<id>/；物化后目录根必须就是包内容。
  const wrapped = {
    ...resources,
    // 匿名公开目录的详情没有 files[] 清单，逐文件校验退化为路径安全校验。
    async detail(_source: 'respub' | 'monkeyai' | 'ohmyinspire', kind: Parameters<typeof resources.detail>[1], id: string) {
      return { ...await resources.detail('respub', kind, id), files: undefined }
    },
    async download() {
      const files = {
        [`design-system-${ref.id}/DESIGN.md`]: '# Design System Apple\n',
        [`design-system-${ref.id}/tokens.css`]: ':root{--brand:#000}\n',
        [`design-system-${ref.id}/components.html`]: '<html><body>apple</body></html>\n',
      }
      const archive = storedZip(files)
      return { bytes: archive.buffer.slice(archive.byteOffset, archive.byteOffset + archive.byteLength) as ArrayBuffer }
    },
  }
  const resource = await materializeDesignSystem(root, ref, wrapped)
  assert.deepEqual(resource.files.sort(), ['DESIGN.md', 'components.html', 'tokens.css'])
  assert.match(readFileSync(join(root, resource.path, 'tokens.css'), 'utf8'), /--brand/)
})

test('resource directory names lower-case before replacing and never produce Windows reserved names', async (t) => {
  assert.match((await materializeVisualStyle(temporary(t), { kind: 'style', id: 'Prototype:Big', version: 'release:rel-1', digest: `sha256:${'a'.repeat(64)}` }, {
    ...resources,
    detail: async () => ({ ref: { kind: 'style', id: 'Prototype:Big', version: 'release:rel-1', digest: `sha256:${'a'.repeat(64)}` }, name: 'Big', description: '', context: 'prototype' }),
  })).path, /^resources\/styles\/prototype-big_[a-f0-9]{24}$/)
})

test('an initial poster task mandates independent image and text layers with optional text techniques', async t => {
  const cwd = temporary(t)
  const state = await initializeDesignTask(cwd, 'poster-session', {
    designType: 'image',
    designTypeSource: 'user',
    initialArtifactType: 'poster',
    templateRef: null,
    designSystemRef: null,
    mediaModelId: null,
  })
  const task = readFileSync(join(cwd, state.localDesignPath, 'DESIGN_TASK.md'), 'utf8')
  assert.match(task, /initial `poster` task.*before calling any media or Canvas write tool.*load the `canvas-workflow` skill with Skill.*select its `poster` route with Workflow/s)
  assert.match(task, /`resolve-subject`.*only one plausible entity remains.*two or more entities.*`AskUserQuestion`.*Multiple sources supporting one candidate.*Do not call media tools.*before the entity is uniquely identified/s)
  assert.match(task, /After browser research is complete.*preserve the user's browser visibility choice.*agents cannot expand or collapse the client browser panel/s)
  assert.match(task, /Agents have no visibility parameter or panel-control tool.*When the user closes the browser, continue all remaining research in the background without reopening it/s)
  assert.doesNotMatch(task, /browser_builtin_(?:set|get)_visibility|visible=(?:true|false)/)
  assert.doesNotMatch(task, /returns to the canvas immediately/)
  assert.match(task, /independent image background.*transparent HTML text overlay.*`pass_through=true`/s)
  assert.match(task, /`canvas_capture_preview`.*`include_node_ids`.*`合成海报`/s)
  assert.match(task, /Text-only posters are not allowed/)
  assert.match(task, /Do not claim completion without all three nodes/)
  assert.match(task, /reuse its node and artifact path.*`passThrough=true`/s)
  assert.match(task, /Selectively apply text-layer rotation.*none is mandatory/s)
  assert.match(task, /references\/builtin-fonts\.md/)
  assert.match(task, /Select the title's exact built-in font family according to the theme, brand, language and actual copy/s)
  assert.match(task, /do not force an artistic font onto every poster or use a Latin-only face for Chinese text/)
  assert.match(task, /verifies actual text glyph sources.*not successful evidence/s)
  assert.match(task, /Read the actual screenshot.*after changing fonts/s)
  assert.doesNotMatch(task, /poster_mode|text_only/)
  assert.doesNotMatch(task, /Create HTML nodes with `canvas_create_html`, import workspace images/)
})

test('an initial video task requires the asynchronous media tool and a canvas video node', async t => {
  const cwd = temporary(t)
  const state = await initializeDesignTask(cwd, 'video-session', {
    designType: 'video',
    designTypeSource: 'user',
    initialArtifactType: 'video',
    templateRef: null,
    designSystemRef: null,
    mediaModelId: null,
  })
  const task = readFileSync(join(cwd, state.localDesignPath, 'DESIGN_TASK.md'), 'utf8')
  assert.match(task, /call `media_generate_video`.*pass its `source_path`.*to `canvas_create_video`/s)
  assert.match(task, /asynchronous video task succeeds.*video node is on the canvas/s)
  assert.match(task, /Do not fall back to an HTML animation/)
  assert.match(task, /Storyboard creation stops at saved, reviewed storyboard text/)
  assert.match(task, /Video creation from storyboards and segment-card production controls are removed/)
  assert.match(task, /preserve media, historical input\/review data, supplier requests and edited projects/)
  assert.match(task, /query unknown original tasks by their original IDs, at most once per user continuation/)
  assert.match(task, /never create a replacement paid submission or claim that reading a task authorizes generation/)
  assert.match(task, /Do not manufacture acceptance or tail frames, automatically continue into other segments/)
  assert.match(task, /For any new explicit image or video request, including one based on a selected production plan or storyboard, use normal independent media tools/)
  assert.match(task, /without invoking a production workflow or adding per-segment confirmation or acceptance stages/)
})

test('design task guides result-oriented image editing without prescribing a special-case workflow', async t => {
  const cwd = temporary(t)
  const state = await initializeDesignTask(cwd, 'image-edit-session', {
    designType: 'image',
    designTypeSource: 'user',
    templateRef: null,
    designSystemRef: null,
    mediaModelId: null,
  })
  const task = readFileSync(join(cwd, state.localDesignPath, 'DESIGN_TASK.md'), 'utf8')
  assert.match(task, /call `canvas_get_selection` first/)
  assert.match(task, /user's intended visual result/)
  assert.match(task, /consider a suitable image-to-image edit or generation approach instead/)
  assert.match(task, /real format and properties, including transparency when required/)
  assert.match(task, /`canvas_create_image\.anchor_node_id`/)
  assert.match(task, /fills an empty image container in place/)
  assert.match(task, /preserves a non-empty image container beside the new result/)
  assert.match(task, /Never delete a canvas container unless the user explicitly asks/)
  assert.doesNotMatch(task, /flat, strongly contrasting background/)
})

test('design task binds materialized style and system files into agent instructions', async t => {
  const cwd = temporary(t)
  const styleRef = fixtureStyleRef('prototype-quiet-saas')
  const systemRef = designSystemRef('linear-app')
  const state = await initializeDesignTask(cwd, 'resource-session', {
    designType: 'prototype',
    designTypeSource: 'user',
    templateRef: null,
    designSystemRef: systemRef,
    styleRef,
    mediaModelId: null,
  }, undefined, undefined, resources)
  const root = join(cwd, state.localDesignPath)
  const task = readFileSync(join(root, 'DESIGN_TASK.md'), 'utf8')
  const context = JSON.parse(readFileSync(join(root, 'design-context.json'), 'utf8'))
  assert.match(task, /resources\/styles\/prototype-quiet-saas_[a-f0-9]{24}\/STYLE\.md/)
  assert.match(task, /resources\/design-systems\/linear-app_[a-f0-9]{24}\//)
  assert.match(task, /`tokens\.css` supplies concrete tokens/)
  assert.match(task, /One canvas HTML node represents exactly one page/)
  assert.match(task, /whether the HTML container is empty or already contains content; do not copy it/)
  assert.match(task, /real relative artifact path/)
  assert.equal(context.styleResources.files[0], 'STYLE.md')
  assert.deepEqual(context.designSystemResources.files, ['DESIGN.md', 'tokens.css', 'components.html'])
})
