import { test } from 'node:test'
import assert from 'node:assert/strict'
import { existsSync, mkdtempSync, readFileSync, readdirSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { fileAttachment, fileAttachments, PastedAttachments } from '../src/main/attachments.ts'

function fixture(t) {
  const dir = mkdtempSync(join(tmpdir(), 'monkeyai-attachments-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  return (name, content) => {
    const path = join(dir, name)
    writeFileSync(path, content)
    return path
  }
}

test('text attachments preserve unicode and reserved path characters through their URI', (t) => {
  const write = fixture(t)
  const path = write('会议 notes #100%.md', '# 会议\ncontent')
  const file = fileAttachment(path)
  assert.equal(file.name, '会议 notes #100%.md')
  assert.equal(fileURLToPath(file.uri), path)
  assert.equal(file.size, Buffer.byteLength('# 会议\ncontent'))
  assert.equal('content' in file, false)
})

test('attachments keep metadata for large text and arbitrary binary files', (t) => {
  const write = fixture(t)
  for (const [name, data] of [
    ['large.txt', 'a'.repeat(100 * 1024 + 1)],
    ['multibyte.txt', '中'.repeat(35000)],
    ['【哲风壁纸】望着天空-章若楠.jpg', Buffer.from([0xff, 0xd8, 0xff, 0, 0xff])],
    ['report.pdf', '%PDF-1.7'],
    ['archive.zip', Buffer.from([0x50, 0x4b, 0, 0xff])],
    ['binary.txt', Buffer.from([0, 10])],
    ['invalid.md', Buffer.from([0xc3, 0x28])],
  ]) {
    const path = write(name, data)
    const file = fileAttachment(path)
    assert.equal(fileURLToPath(file.uri), path)
    assert.equal(file.name, name)
    assert.equal(file.size, Buffer.byteLength(data))
    assert.equal('content' in file, false)
  }
})

test('the picker rejects missing paths and directories without reading them as files', (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'monkeyai-attachment-folder-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  assert.throws(() => fileAttachment(dir), /attachment_not_file/)
  assert.throws(() => fileAttachment(join(dir, 'missing.jpg')), /attachment_unavailable/)
})

test('drop and picker paths share validation and deduplicate repeated files', (t) => {
  const write = fixture(t)
  const path = write('拖入的照片 #1.jpg', Buffer.from([0xff, 0xd8, 0, 0xff]))
  assert.deepEqual(fileAttachments([path, path]), [fileAttachment(path)])
  assert.deepEqual(fileAttachments([]), [])
  for (const value of [null, path, [path, 42], ['relative.txt'], [''], [path + '\0']]) {
    assert.throws(() => fileAttachments(value), /attachment_invalid_paths/)
  }
})

test('pasted screenshots retain their bytes and name, while copied files retain their original path', async (t) => {
  const root = mkdtempSync(join(tmpdir(), 'monkeyai-paste-test-'))
  t.after(() => rmSync(root, { recursive: true, force: true }))
  const store = new PastedAttachments(root)
  t.after(() => store.dispose())
  const original = join(root, '复制的文档 #1.pdf')
  writeFileSync(original, '%PDF-1.7')
  const data = new Uint8Array(300000).fill(0xff)
  const image = { name: '截图.png', data }
  const files = await store.resolve([{ path: original }, image, { path: original }, image])
  assert.equal(files.length, 2)
  assert.deepEqual(files[0], fileAttachment(original))
  assert.equal(files[1].name, '截图.png')
  const saved = fileURLToPath(files[1].uri)
  assert.ok(saved.startsWith(join(root, 'monkeyai-paste-')))
  assert.ok(saved.endsWith('.png'))
  assert.deepEqual(readFileSync(saved), Buffer.from(data))
  assert.equal(files[1].size, data.length)
  if (process.platform !== 'win32') assert.equal(statSync(saved).mode & 0o777, 0o600)
  const again = await Promise.all([store.resolve([image]), store.resolve([image])])
  assert.deepEqual(again, [[files[1]], [files[1]]])
  store.dispose()
  assert.equal(existsSync(saved), false)
  assert.equal(existsSync(original), true, 'disposing only removes the app-owned temporary copies')
  await assert.rejects(store.resolve([image]), /attachment_paste_failed/)
})

test('concurrent screenshot pastes share a completed file and untrusted names cannot escape the temporary directory', async (t) => {
  const root = mkdtempSync(join(tmpdir(), 'monkeyai-paste-test-'))
  t.after(() => rmSync(root, { recursive: true, force: true }))
  const store = new PastedAttachments(root)
  t.after(() => store.dispose())
  const source = { name: '../../截图.png', data: new Uint8Array(200000).fill(42) }
  const [first, second] = await Promise.all([store.resolve([source]), store.resolve([source])])
  assert.deepEqual(first, second)
  const path = fileURLToPath(first[0].uri)
  assert.ok(path.startsWith(join(root, 'monkeyai-paste-')))
  assert.equal(statSync(path).size, source.data.length)
  assert.equal(readdirSync(root).length, 1)
})

test('invalid paste data and missing copied files fail before writing screenshot copies', async (t) => {
  const root = mkdtempSync(join(tmpdir(), 'monkeyai-paste-test-'))
  t.after(() => rmSync(root, { recursive: true, force: true }))
  const store = new PastedAttachments(root)
  t.after(() => store.dispose())
  for (const sources of [null, {}, [null], [{path:'relative.txt'}], [{path:root+'\0'}], [{name:'',data:new Uint8Array()}], [{name:'image.png',data:'bytes'}]]) {
    await assert.rejects(store.resolve(sources), /attachment_invalid_paste/)
  }
  await assert.rejects(store.resolve([{ name:'image.png', data:new Uint8Array([1,2,3]) }, { path:join(root,'missing.txt') }]), /attachment_unavailable/)
  assert.deepEqual(readdirSync(root), [])
  const failed = new PastedAttachments(join(root, 'missing-directory'))
  await assert.rejects(failed.resolve([{ name:'image.png', data:new Uint8Array([1,2,3]) }]), /attachment_paste_failed/)
  failed.dispose()
})
