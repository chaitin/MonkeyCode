import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { fileAttachment } from '../src/main/attachments.ts'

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

test('attachments respect the engine byte limit, including multibyte text', (t) => {
  const write = fixture(t)
  assert.equal(fileAttachment(write('limit.txt', 'a'.repeat(100 * 1024))).size, 100 * 1024)
  assert.throws(() => fileAttachment(write('large.txt', 'a'.repeat(100 * 1024 + 1))), /attachment_too_large/)
  assert.throws(() => fileAttachment(write('multibyte.txt', '中'.repeat(35000))), /attachment_too_large/)
})

test('binary documents and non UTF-8 content cannot be silently sent as text', (t) => {
  const write = fixture(t)
  for (const [name, data] of [
    ['image.png', 'fake'],
    ['report.pdf', '%PDF-1.7'],
    ['binary.txt', Buffer.from([0, 10])],
    ['invalid.md', Buffer.from([0xc3, 0x28])],
  ]) {
    assert.throws(() => fileAttachment(write(name, data)), /attachment_unsupported/)
  }
})
