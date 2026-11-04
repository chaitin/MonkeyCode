import { test, type TestContext } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, readFileSync, rmSync, existsSync } from 'node:fs'
import { execFileSync } from 'node:child_process'
import { tmpdir } from 'node:os'
import { join, isAbsolute } from 'node:path'
import { materializeDesignSystem, materializeVisualStyle } from './design-resources.ts'
import { initializeDesignTask, persistDesignSystemSelection, persistDesignStyleDecision, withImageVisualStyle } from '../task/task.ts'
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

test('image style is appended without changing the prompt prefix and follows current selections', async t => {
  const cwd = temporary(t)
  const state = await initializeDesignTask(cwd, 'image-style', {
    designType: 'image', designTypeSource: 'user', initialArtifactType: 'image',
    templateRef: null, designSystemRef: null, mediaModelId: null,
  }, undefined, undefined, resources)
  const context = { sessionId: 'image-style', cwd, payload: state }
  const prompt = '窗边的猫，招牌文字为「HELLO」。'
  assert.equal(withImageVisualStyle({ ...context, payload: {} }, prompt), prompt)
  assert.equal(withImageVisualStyle(context, prompt), prompt)
  await persistDesignStyleDecision(cwd, state, 'selected', fixtureStyleRef('prototype-swiss-minimal'), resources)
  const styled = withImageVisualStyle(context, prompt)
  assert.ok(styled.startsWith(prompt + '\n\nSelected visual style: Swiss minimal\n'))
  assert.match(styled, /Precise grid, red geometric accents, and disciplined whitespace/)
  assert.doesNotMatch(styled, /STYLE\.md|DESIGN\.md|Usage contract|resources\//)
  assert.equal(withImageVisualStyle(context, prompt), styled, '相同选择产生完全相同的请求，不加时间戳或随机值')
  await persistDesignStyleDecision(cwd, state, 'selected', fixtureStyleRef('prototype-quiet-saas'), resources)
  const switched = withImageVisualStyle(context, prompt)
  assert.ok(switched.startsWith(prompt))
  assert.match(switched, /Quiet SaaS/)
  assert.doesNotMatch(switched, /Swiss minimal|red geometric/)
  await persistDesignStyleDecision(cwd, state, 'skipped', null, resources)
  assert.equal(withImageVisualStyle(context, prompt), prompt)
  const initial = await initializeDesignTask(cwd, 'initial-style', {
    designType: 'image', designTypeSource: 'user', initialArtifactType: 'image',
    templateRef: null, designSystemRef: null, mediaModelId: null,
    styleRef: fixtureStyleRef('prototype-swiss-minimal'),
  }, undefined, undefined, resources)
  assert.equal(withImageVisualStyle({ ...context, payload: initial }, prompt), styled, '首页创建时的风格也生效')
  await persistDesignStyleDecision(cwd, initial, 'selected', fixtureStyleRef('prototype-swiss-minimal'), {
    ...resources,
    detail: async (...args) => ({ ...await resources.detail(...args), description: '' }),
  })
  assert.match(withImageVisualStyle({ ...context, payload: initial }, prompt), /Selected visual style: Swiss minimal/, '描述为空仍保留所选风格名称')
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

test('an initial poster uses shared image design with conditional layering and reusable review', async t => {
  const cwd = temporary(t)
  const state = await initializeDesignTask(cwd, 'poster-session', {
    designType: 'image', designTypeSource: 'user', initialArtifactType: 'poster',
    templateRef: null, designSystemRef: null, mediaModelId: null,
  })
  const task = readFileSync(join(cwd, state.localDesignPath, 'DESIGN_TASK.md'), 'utf8')
  assert.match(task, /initial `poster` task.*load the `canvas-workflow` skill.*shared `image` route/s)
  assert.match(task, /resolve-subject.*before creation.*conditionally loads `poster-design`/s)
  assert.match(task, /Choose flat output when editable text is not needed.*layered output when editable text is requested/s)
  assert.match(task, /In layered mode.*independent image background.*transparent HTML text overlay.*`pass_through=true`/s)
  assert.match(task, /`canvas_capture_preview`.*`include_node_ids`/s)
  assert.match(task, /`design-review`.*real previews, five roles and at most three rounds/s)
  assert.match(task, /preserve existing work when the user cancels or changes tasks/)
  assert.match(task, /references-and-capabilities.*matching available specialist skill.*SkillSearch first.*matching result with Skill.*SkillSearch finds no matching skill.*search for related external skills only after that result/s)
  assert.match(task, /not in parallel with SkillSearch.*actual project links.*original SKILL.md.*required references/s)
  assert.match(task, /introductions, summaries and size guides.*not substitutes for the original skill/s)
  assert.doesNotMatch(task, /our skill catalog|neither built-in skills nor the catalog/)
  assert.match(task, /tool-reported availability requirements.*Skill only for available entries/s)
  assert.match(task, /complete adapted skill body only for the current conversation/)
  assert.match(task, /do not create or modify skill files.*design directory or elsewhere/)
  assert.doesNotMatch(task, /SKILL\.(?:source|adapted)\.md/)
  assert.match(task, /full design method, steps and quality requirements.*tool calls, parameters, paths, inputs\/outputs and export procedures/s)
  assert.match(task, /Verify the original and adapted bodies.*before reporting adaptation complete.*complete adapted body.*Workflow complete_step evidence/s)
  assert.match(task, /File existence or successful writes are not completion criteria/)
  assert.match(task, /Planning, production and design-review must use and follow the complete adapted body in the conversation step evidence/)
  assert.match(task, /missing after session recovery or context compaction.*re-read the original source and required references and adapt again.*do not reconstruct it from a summary or write recovery files/s)
  assert.match(task, /Adaptation must not change Workflow steps, permissions, previews or review requirements/)
  assert.match(task, /original body or required references cannot be obtained.*report the gap and do not claim successful adaptation/s)
  assert.match(task, /Generic image knowledge and brand-identity research do not replace this search/)
  assert.match(task, /user forbids networking.*tools are unavailable or fail.*actual search finds no suitable source.*record that evidence/s)
  assert.match(task, /Do not execute external scripts/)
  assert.doesNotMatch(task, /design-skill-adaptation/)
  assert.match(task, /Agents have no visibility parameter or panel-control tool/)
  assert.doesNotMatch(task, /browser_builtin_(?:set|get)_visibility|visible=(?:true|false)/)
  assert.doesNotMatch(task, /Every poster must have|Text-only posters are not allowed/)
  assert.doesNotMatch(task, /select its `poster` route/)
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
  for (const file of context.designSystemResources.files) {
    assert.ok(readFileSync(join(root, context.designSystemResources.path, file)).length)
  }
})

test('任务中切换设计系统后引用真实目录，失败保留上一次可用资源', async t => {
  const cwd = temporary(t)
  const state = await initializeDesignTask(cwd, 'switch-system', {
    designType: 'prototype', designTypeSource: 'user', templateRef: null,
    designSystemRef: designSystemRef('apple'), mediaModelId: null,
  }, undefined, undefined, resources)
  const root = join(cwd, state.localDesignPath)
  const contextPath = join(root, 'design-context.json')
  const taskPath = join(root, 'DESIGN_TASK.md')
  await persistDesignSystemSelection(cwd, state, designSystemRef('linear-app'), resources)
  const context = JSON.parse(readFileSync(contextPath, 'utf8'))
  assert.equal(context.designSystemRef.id, 'linear-app')
  const path = `${root}/${context.designSystemResources.path}/`
  assert.match(path, /linear-app_[a-f0-9]{24}\/$/)
  assert.ok(readFileSync(taskPath, 'utf8').includes(path))
  for (const file of context.designSystemResources.files) assert.ok(readFileSync(join(path, file)).length)
  const before = [readFileSync(contextPath, 'utf8'), readFileSync(taskPath, 'utf8')]
  await assert.rejects(persistDesignSystemSelection(cwd, state, designSystemRef('apple'), {
    ...resources, download: async () => { throw new Error('download_failed') },
  }), /download_failed/)
  assert.deepEqual([readFileSync(contextPath, 'utf8'), readFileSync(taskPath, 'utf8')], before)
  await persistDesignSystemSelection(cwd, state, null, resources)
  assert.equal(JSON.parse(readFileSync(contextPath, 'utf8')).designSystemResources, null)
  assert.match(readFileSync(taskPath, 'utf8'), /Design System reference: none/)
})

test('从另一工作目录仍能按任务说明读取风格和设计系统', async t => {
  const cwd = temporary(t)
  const otherWorktree = temporary(t)
  const state = await initializeDesignTask(cwd, 'worktree-resources', {
    designType: 'prototype', designTypeSource: 'user', templateRef: null,
    styleRef: fixtureStyleRef('prototype-quiet-saas'), designSystemRef: designSystemRef('apple'), mediaModelId: null,
  }, undefined, undefined, resources)
  const root = join(cwd, state.localDesignPath)
  const verify = () => {
    const task = readFileSync(join(root, 'DESIGN_TASK.md'), 'utf8')
    const stylePath = task.match(/Visual style reference:.*?Read `([^`]+)`/)?.[1]
    const systemPath = task.match(/Design System reference:.*?package in `([^`]+)`/)?.[1]
    assert.ok(stylePath && isAbsolute(stylePath))
    assert.ok(systemPath && isAbsolute(systemPath))
    for (const path of [stylePath, join(systemPath, 'DESIGN.md'), join(systemPath, 'tokens.css'), join(systemPath, 'components.html')]) {
      const output = execFileSync(process.execPath, ['-e', 'process.stdout.write(require("node:fs").readFileSync(process.argv[1]))', path], { cwd: otherWorktree, encoding: 'utf8' })
      assert.ok(output.length)
    }
    assert.ok(task.includes(join(root, 'design-context.json')))
    assert.equal(existsSync(join(otherWorktree, state.localDesignPath)), false)
  }
  verify()
  await persistDesignStyleDecision(cwd, state, 'selected', fixtureStyleRef('prototype-swiss-minimal'), resources)
  await persistDesignSystemSelection(cwd, state, designSystemRef('linear-app'), resources)
  verify()
})

test('任务中切换风格失败不覆盖已有选择', async t => {
  const cwd = temporary(t)
  const state = await initializeDesignTask(cwd, 'switch-style', {
    designType: 'prototype', designTypeSource: 'user', templateRef: null,
    designSystemRef: null, styleRef: fixtureStyleRef('prototype-quiet-saas'), mediaModelId: null,
  }, undefined, undefined, resources)
  const root = join(cwd, state.localDesignPath)
  const before = readFileSync(join(root, 'design-context.json'), 'utf8')
  await assert.rejects(persistDesignStyleDecision(cwd, state, 'selected', fixtureStyleRef('prototype-swiss-minimal'), {
    ...resources, detail: async () => { throw new Error('detail_failed') },
  }), /detail_failed/)
  assert.equal(readFileSync(join(root, 'design-context.json'), 'utf8'), before)
})
