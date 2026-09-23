import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtemp, mkdir, readFile, readdir, rm, symlink, writeFile } from 'node:fs/promises'
import { join, resolve } from 'node:path'
import { tmpdir } from 'node:os'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { attachmentMessage, splitAttachmentMessage, stageAttachments } from './attachments.ts'
import { projectEvent, type ProjectionState } from './session-projector.ts'

async function fixture(t: any) {
  const root = await mkdtemp(join(tmpdir(), 'monkeyai-attachment-copy-'))
  t.after(() => rm(root, { recursive: true, force: true }))
  const workspace = join(root, '工作区 with spaces')
  await mkdir(workspace)
  return { root, workspace }
}

test('arbitrary attachments are copied intact and sent as whitespace-free paths, not inline contents', async (t) => {
  const { root, workspace } = await fixture(t)
  const inputs = [
    { name: '【哲风壁纸】望着天空-章若楠 #1.jpg', data: Buffer.from([0xff, 0xd8, 0, 0xff]) },
    { name: 'large 文件.txt', data: Buffer.from('附件原文'.repeat(40000)) },
    { name: 'report.pdf', data: Buffer.from('%PDF-1.7\x00\xff', 'binary') },
    { name: 'archive.zip', data: Buffer.from([0x50, 0x4b, 0, 0xff]) },
    { name: 'invalid-UTF8.md', data: Buffer.from([0xc3, 0x28]) },
  ]
  const sources = []
  for (const input of inputs) {
    const path = join(root, input.name)
    await writeFile(path, input.data)
    sources.push({ name: input.name, path })
  }
  const result = await stageAttachments(workspace, sources)
  for (const [index, file] of result.references.entries()) {
    assert.ok(!/\s/.test(file.path), file.path)
    assert.deepEqual(await readFile(resolve(workspace, file.path)), inputs[index]!.data)
    assert.equal(file.name, inputs[index]!.name)
  }
  assert.equal(result.references[0]!.isImage, true)
  assert.ok(result.references.slice(1).every((file) => !file.isImage))
  const prompt = attachmentMessage('请检查附件\n', result.references)
  assert.ok(prompt.includes('[图片] .monkeyai/uploads/'))
  assert.ok(!prompt.includes('附件原文'))
  const restored = splitAttachmentMessage(prompt, workspace)
  assert.equal(restored.text, '请检查附件\n')
  assert.deepEqual(restored.files.map((file) => file.name), inputs.map((input) => input.name))
  for (const [index, file] of restored.files.entries()) assert.deepEqual(await readFile(fileURLToPath(file.uri)), inputs[index]!.data)
  assert.equal(await readFile(join(workspace, '.monkeyai/uploads/.gitignore'), 'utf8'), '*\n')
})

test('same-named attachments and subsequent sends never overwrite earlier copies', async (t) => {
  const { root, workspace } = await fixture(t)
  const first = join(root, 'first.txt'), second = join(root, 'second.txt')
  await writeFile(first, 'one')
  await writeFile(second, 'two')
  const a = await stageAttachments(workspace, [{ name: 'same.txt', path: first }, { name: 'same.txt', path: second }])
  const b = await stageAttachments(workspace, [{ name: 'same.txt', path: first }])
  assert.equal(new Set([...a.references, ...b.references].map((file) => file.path)).size, 3)
  await rm(first)
  assert.equal(await readFile(resolve(workspace, a.references[0]!.path), 'utf8'), 'one')
  assert.equal(await readFile(resolve(workspace, a.references[1]!.path), 'utf8'), 'two')
})

test('failed or aborted preparation removes the new batch and preserves earlier files', async (t) => {
  const { root, workspace } = await fixture(t)
  const file = join(root, 'file.bin')
  await writeFile(file, Buffer.from([0, 255]))
  const good = await stageAttachments(workspace, [{ name: 'file.bin', path: file }])
  const before = await readdir(join(workspace, '.monkeyai/uploads'))
  await assert.rejects(stageAttachments(workspace, [{ name: 'file.bin', path: file }, { name: 'missing', path: join(root, 'missing') }]), /attachment_unavailable/)
  assert.deepEqual(await readdir(join(workspace, '.monkeyai/uploads')), before)
  const controller = new AbortController()
  controller.abort()
  await assert.rejects(stageAttachments(workspace, [{ name: 'file.bin', path: file }], controller.signal), { name: 'AbortError' })
  const pending = new AbortController()
  const preparing = stageAttachments(workspace, [{ name: 'file.bin', path: file }], pending.signal)
  queueMicrotask(() => pending.abort())
  await assert.rejects(preparing, { name: 'AbortError' })
  await assert.rejects(stageAttachments(workspace, [{ name: 'directory', path: root }]), /attachment_not_file/)
  assert.deepEqual(await readdir(join(workspace, '.monkeyai/uploads')), before)
  assert.deepEqual(await readFile(resolve(workspace, good.references[0]!.path)), Buffer.from([0, 255]))
})

test('workspace attachment directories cannot redirect writes through a symlink', async (t) => {
  const { root, workspace } = await fixture(t)
  const outside = join(root, 'outside')
  await mkdir(outside)
  const file = join(root, 'file.txt')
  await writeFile(file, 'content')
  await symlink(outside, join(workspace, '.monkeyai'), process.platform === 'win32' ? 'junction' : 'dir')
  await assert.rejects(stageAttachments(workspace, [{ name: 'file.txt', path: file }]), /attachment_directory_invalid/)
  assert.deepEqual(await readdir(outside), [])
})

test('attachment-only prompts round-trip original names; lookalike user text stays text', () => {
  const files = [{ path: '.monkeyai/uploads/attachment-ABC123/1-file.jpg', name: 'a "quoted"\nname\t.jpg', isImage: true }]
  const message = attachmentMessage('', files)
  assert.equal(message.split('\n').length, 1)
  assert.equal(splitAttachmentMessage(message, '/workspace').text, '')
  assert.equal(splitAttachmentMessage(message, '/workspace').files[0]!.name, files[0]!.name)
  for (const text of ['[文件] docs/readme.md', '[图片] /some/path.jpg', '[文件] .monkeyai/uploads/folder/..\t"bad"', '[文件] .monkeyai/uploads/folder/file.txt\tnot-json']) {
    assert.deepEqual(splitAttachmentMessage(text, '/workspace'), { text, files: [], canvasNodes: [] })
  }
})

test('canvas node references round-trip into immutable message parts', () => {
  const canvasNodes = [
    { id: 'text-layer', title: 'SK-II 前男友面膜文字层', nodeType: 'html' as const },
    { id: 'hero-image', title: '产品主图', nodeType: 'image' as const },
  ]
  const message = attachmentMessage('多加点字介绍', [], canvasNodes)
  const restored = splitAttachmentMessage(message, '/workspace')
  assert.equal(restored.text, '多加点字介绍')
  assert.deepEqual(restored.canvasNodes, canvasNodes)

  const state: ProjectionState = { info: { id: 'canvas', cwd: '/workspace', mode: 'auto', status: 'created', createdAt: '', updatedAt: '' }, pending: null }
  projectEvent(state, { version: 1, seq: 1, at: '2026-09-09T00:00:00Z', direction: 'out', message: {
    jsonrpc: '2.0', id: 1, method: 'session/sendMessage', params: { session_id: 'canvas', message },
  } })
  assert.deepEqual(state.pending!.messages[0]!.parts.slice(0, 2), canvasNodes.map(node => ({ type: 'canvas_node', ...node })))
})

test('staged canvas image keeps its node identity', async (t) => {
  const { root, workspace } = await fixture(t)
  const path = join(root, 'canvas.png')
  await writeFile(path, Buffer.from([0x89, 0x50, 0x4e, 0x47]))
  const staged = await stageAttachments(workspace, [{ name: '主标', path, canvasNodeId: 'image-1' }])
  assert.equal(staged.references[0]?.canvasNodeId, 'image-1')
  assert.equal(splitAttachmentMessage(attachmentMessage('', staged.references, [{ id: 'image-1', title: '主标', nodeType: 'image' }]), workspace).files[0]?.canvasNodeId, 'image-1')
})

test('canvas image attachment keeps its node identity without hiding a manual file with the same name', () => {
  const name = 'MonkeyAI 主标 · 深蓝萃泽'
  const manual = { path: '.monkeyai/uploads/attachment-ABC123/1-manual.txt', name, isImage: false }
  const canvas = { path: '.monkeyai/uploads/attachment-ABC123/2-canvas.png', name, isImage: true, canvasNodeId: 'image-1' }
  const message = attachmentMessage('丑', [manual, canvas], [{ id: 'image-1', title: name, nodeType: 'image' }])
  const restored = splitAttachmentMessage(message, '/workspace')
  assert.deepEqual(restored.files, [
    { type: 'file', name, uri: pathToFileURL(join('/workspace', manual.path)).href },
    { type: 'file', name, uri: pathToFileURL(join('/workspace', canvas.path)).href, canvasNodeId: 'image-1' },
  ])
  const state: ProjectionState = { info: { id: 'canvas', cwd: '/workspace', mode: 'auto', status: 'created', createdAt: '', updatedAt: '' }, pending: null }
  projectEvent(state, { version: 1, seq: 1, at: '2026-09-09T00:00:00Z', direction: 'out', message: {
    jsonrpc: '2.0', id: 1, method: 'session/sendMessage', params: { session_id: 'canvas', message },
  } })
  assert.deepEqual(state.pending!.messages[0]!.parts.slice(-2), restored.files)
})

test('native path attachments restore text and original names in the conversation projection', () => {
  const workspace = join(tmpdir(), 'attachment-workspace')
  const state: ProjectionState = { info: { id: 'attachment', cwd: workspace, mode: 'auto', status: 'created', createdAt: '', updatedAt: '' }, pending: null }
  const name = '会议 notes #100%.md'
  const path = '.monkeyai/uploads/attachment-ABC123/1-notes.md'
  projectEvent(state, { version: 1, seq: 1, at: '2026-09-09T00:00:00Z', direction: 'out', message: {
    jsonrpc: '2.0', id: 1, method: 'session/sendMessage', params: { session_id: 'attachment', message: attachmentMessage('Read these notes', [{ path, name, isImage: false }]) },
  } })
  assert.deepEqual(state.pending!.messages[0]!.parts, [{ type: 'text', text: 'Read these notes' }, { type: 'file', name, uri: pathToFileURL(join(workspace, path)).href }])
})
