/**
 * [INPUT]: 依赖真实输入框与可控上传能力、宿主和草稿。
 * [OUTPUT]: 验证能力禁用、原生引用保留和移除后的回收。
 * [POS]: 远程附件的界面入口回归；字节传输由 uploads.test.ts 验证。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { fixture, tick } from './helpers/composer.ts'
import { saveDraft } from '../src/features/sessions/drafts.ts'

test('a remote window waits for upload negotiation before enabling file selection', () => {
  const f = fixture()
  f.uploadsUnknown()
  const composer = f.mount('remote-waiting')
  assert.equal(composer.button('composer.addAttachment').props.disabled, true)
  f.uploads(true)
  assert.equal(composer.button('composer.addAttachment').props.disabled, false)
})

test('unavailable remote uploads disable picking and prevent drag or paste from reading files', async () => {
  const f = fixture()
  f.uploads(false)
  f.files([{ uri: 'monkeyai-upload-source:10000000-0000-4000-8000-000000000001', name: 'photo.png' }])
  const composer = f.mount('remote-unavailable')
  assert.equal(composer.button('composer.addAttachment').props.disabled, true)
  assert.equal(composer.find('ComposerMenu')[0].props.filesDisabledHint, 'errors.codes.uploads_unavailable')
  composer.button('composer.addAttachment').props.onClick()
  composer.drag('onDrop', [{ name: 'photo.png' }])
  composer.paste([{ name: 'photo.png' }])
  await tick()
  assert.deepEqual(f.drops, [])
  assert.deepEqual(f.pastes, [])
  assert.deepEqual(composer.filenames(), [])
})

test('a remote attachment keeps its native reference in the draft and removing it releases that reference', async () => {
  const f = fixture(), uri = 'monkeyai-upload-source:10000000-0000-4000-8000-000000000001'
  f.uploads(true)
  f.files([{ uri, name: 'photo.png', size: 128 }])
  const composer = f.mount('remote-attachment')
  composer.button('composer.addAttachment').props.onClick()
  await tick()
  assert.deepEqual(composer.attachmentImages()[0].props.source, { kind: 'host', uri })
  assert.deepEqual(f.mount('remote-attachment').filenames(), ['photo.png'])
  composer.button('composer.removeAttachment').props.onClick()
  await tick()
  assert.deepEqual(f.discarded, [uri])
  assert.deepEqual(composer.filenames(), [])
})

test('a restored reused attachment previews through its execution device and survives submission', async () => {
  const f = fixture()
  f.uploads(true)
  const fileRef = { serverId: 'aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa', userId: 'bbbbbbbb-bbbb-bbbb-bbbb-bbbbbbbbbbbb', machineId: 'cccccccc-cccc-cccc-cccc-cccccccccccc', sessionId: 'session', path: 'photo.png' }
  const file = { name: 'photo.png', uri: 'file:///C:/work/photo.png', fileRef }
  saveDraft('reuse', { text: 'again', files: [file] })
  const submitted: unknown[] = []
  const composer = f.mount('reuse', { sessionId: 'session', onSubmit: async (...args: unknown[]) => { submitted.push(args) } })
  assert.deepEqual(composer.attachmentImages()[0].props.source, { kind: 'workspace', sessionId: 'session', path: file.uri, fileRef })
  assert.deepEqual(f.mount('reuse').filenames(), ['photo.png'])
  composer.key()
  await tick()
  assert.deepEqual(submitted, [['again', [file]]])
  assert.deepEqual(f.discarded, [])
})
