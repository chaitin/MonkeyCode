/**
 * [INPUT]: 真实设计 MCP 与测试会话、已提交幻灯片及执行端导出替身。
 * [OUTPUT]: 核验自动工作流与窗口导出各自的参数、文件归属和报告语言。
 * [POS]: 设计进程到执行设备的 PPTX 集成回归。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
import test from 'node:test'
import assert from 'node:assert/strict'
import { readFile, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { selection, startDesign } from './harness.ts'

test('会话内真实 MCP 链路自动调用执行端导出而非要求用户点按钮', async t => {
  const languages: unknown[] = []
  let workspace = ''
  let session = ''
  const f = await startDesign(t, { exportPptx: async args => {
    languages.push(args.language)
    assert.equal(args.session_id, session)
    assert.equal(args.outputPath, 'presentation.pptx')
    assert.equal(args.reuseExisting, false)
    const manifest = JSON.parse(await readFile(join(workspace, String(args.manifestPath)), 'utf8'))
    assert.equal(manifest.slides.length, 1)
    await writeFile(join(workspace, 'presentation.pptx'), '执行端导出替身')
    return { saved: false, workspacePath: 'presentation.pptx', slideCount: 1, validation: { status: 'unavailable', reportPath: '' } }
  } })
  workspace = f.workspace
  const client = f.client('pptx-workflow')
  await client.init()
  session = await client.newSession({ capabilities: { design: { ...selection, designType: 'slide_deck' } } })
  await f.ui('design_style_decision', { sessionId: session, decision: 'skipped' })
  const page = await f.agentTool<{ node: { id: string }; artifact_path: string }>(session, 'monkeyai-canvas', 'canvas_create_html', { title: '第一张', slide_index: 1 })
  assert.notEqual(page.isError, true, page.text)
  await writeFile(join(page.result!.artifact_path, 'index.html'), '<!doctype html><html><body><h1>本轮页面</h1></body></html>')
  assert.notEqual((await f.agentTool(session, 'monkeyai-canvas', 'canvas_commit_html', { node_id: page.result!.node.id })).isError, true)
  const prepared = await f.agentTool(session, 'monkeyai-canvas', 'canvas_prepare_pptx', {})
  assert.notEqual(prepared.isError, true, prepared.text)
  assert.deepEqual(languages, [])
  const exported = await f.agentTool<{ exported: boolean; output_path: string; slide_count: number; validation: { status: string } }>(session, 'monkeyai-canvas', 'canvas_export_pptx', {})
  assert.notEqual(exported.isError, true, exported.text)
  assert.equal(exported.result!.exported, true)
  assert.equal(exported.result!.output_path, join(workspace, 'presentation.pptx'))
  assert.equal(exported.result!.slide_count, 1)
  assert.equal(exported.result!.validation.status, 'unavailable')
  assert.deepEqual(languages, [undefined])
  assert.equal(await readFile(exported.result!.output_path, 'utf8'), '执行端导出替身')
  for (const language of ['ar', 'ja-JP', 'unsupported', undefined]) {
    await f.ui('canvas_export_pptx', { sessionId: session, ...(language ? { language } : {}) })
  }
  assert.deepEqual(languages, [undefined, 'ar', 'ja-JP', undefined, undefined])
})
