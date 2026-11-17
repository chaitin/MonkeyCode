import assert from 'node:assert/strict'
import test from 'node:test'
import { mkdtemp, readFile, realpath, rm, symlink, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { CanvasStore } from './store.ts'
import { DesignCanvasService } from './service.ts'
import { CanvasTools } from './tools.ts'
import { DesignSessions } from '../sessions.ts'
import { exportWorkflowPptx } from './pptx-export.ts'

async function fixture(t: test.TestContext) {
  const cwd = await realpath(await mkdtemp(join(tmpdir(), 'pptx-workflow-')))
  t.after(() => rm(cwd, { recursive: true, force: true }))
  const sessions = new DesignSessions(async () => { throw new Error('不应查询其他会话') })
  sessions.created('session', cwd, { canvasId: 'deck', designType: 'slide_deck', styleDecision: 'skipped' })
  const store = new CanvasStore()
  store.create(cwd, { id: 'deck', title: '测试文稿' })
  const canvas = new DesignCanvasService(sessions, store)
  const slide = await canvas.createHtml('session', { title: '第一页', slideIndex: 1 })
  await writeFile(join(slide.artifactPath, 'index.html'), '<!doctype html><html><body><h1>本轮内容</h1></body></html>')
  await canvas.commitHtml('session', slide.node.id)
  return { cwd, sessions, canvas }
}

test('workflow 导出绑定真实会话且检查失败不抹掉文件成功回执', async t => {
  const f = await fixture(t)
  let calls = 0
  const validation = { status: 'failed', reportPath: 'report.json' }
  const tools = new CanvasTools({
    service: f.canvas, session: () => 'session', changed: () => {},
    capture: async () => { throw new Error('本测试不截图') }, juryChanged: () => {},
    exportPptx: id => exportWorkflowPptx(id, f.canvas, f.sessions, async request => {
      calls++
      assert.deepEqual(request, { session_id: 'session', manifestPath: '.monkeyai/design/deck/slide-manifest.json', outputPath: 'presentation.pptx', reuseExisting: false })
      const manifest = JSON.parse(await readFile(join(f.cwd, request.manifestPath), 'utf8'))
      assert.equal(manifest.slides.length, 1)
      await writeFile(join(f.cwd, 'presentation.pptx'), '本测试的桌面导出替身产物')
      return { saved: false, workspacePath: 'presentation.pptx', slideCount: 1, validation }
    }),
  })
  const context = { headers: {}, signal: new AbortController().signal, progress: async () => {} }
  await tools.handle('canvas_prepare_pptx', {}, context)
  assert.equal(calls, 0, '准备清单不能提前导出')
  const injected = await tools.handle('canvas_export_pptx', { sessionId: 'other', outputPath: '../other.pptx' }, context)
  assert.equal(injected.isError, true)
  assert.equal(calls, 0)
  const result = await tools.handle('canvas_export_pptx', {}, context)
  assert.notEqual(result.isError, true)
  assert.deepEqual(result.structuredContent, { exported: true, output_path: join(f.cwd, 'presentation.pptx'), slide_count: 1, validation })
  assert.equal(calls, 1)
})

test('未提交页面不能触发桌面导出', async t => {
  const f = await fixture(t)
  await f.canvas.createHtml('session', { title: '未完成', slideIndex: 2 })
  let calls = 0
  await assert.rejects(exportWorkflowPptx('session', f.canvas, f.sessions, async () => { calls++; return {} }))
  assert.equal(calls, 0)
})

test('桌面失败时保留上一版且不返回 exported', async t => {
  const f = await fixture(t)
  const file = join(f.cwd, 'presentation.pptx')
  await writeFile(file, '上一版')
  await assert.rejects(exportWorkflowPptx('session', f.canvas, f.sessions, async () => { throw new Error('转换失败') }), /转换失败/)
  assert.equal(await readFile(file, 'utf8'), '上一版')
})

test('拒绝只有文字成功却没有文件或页数不符的回执', async t => {
  const f = await fixture(t)
  const result = { workspacePath: 'presentation.pptx', slideCount: 1 }
  await assert.rejects(exportWorkflowPptx('session', f.canvas, f.sessions, async () => result), /ENOENT/)
  await writeFile(join(f.cwd, 'presentation.pptx'), '测试文件')
  await assert.rejects(exportWorkflowPptx('session', f.canvas, f.sessions, async () => ({ ...result, slideCount: 2 })), /invalid_pptx_export_result/)
  await writeFile(join(f.cwd, 'presentation.pptx'), '')
  await assert.rejects(exportWorkflowPptx('session', f.canvas, f.sessions, async () => result), /invalid_pptx_export_result/)
})

test('输出回执不能指向工作区外的符号链接', async t => {
  const f = await fixture(t)
  const outside = await mkdtemp(join(tmpdir(), 'pptx-outside-'))
  t.after(() => rm(outside, { recursive: true, force: true }))
  const external = join(outside, 'presentation.pptx')
  await writeFile(external, '其他目录文件')
  await symlink(external, join(f.cwd, 'presentation.pptx'))
  await assert.rejects(exportWorkflowPptx('session', f.canvas, f.sessions, async () => ({ workspacePath: 'presentation.pptx', slideCount: 1 })), /invalid_pptx_export_result/)
})
