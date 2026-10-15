/**
 * [INPUT]: 依赖固定 Go 归档、文件摘要与根目录删除补丁。
 * [OUTPUT]: 验证win7-toolchain的校验失败与边界行为。
 * [POS]: 固定工具链与输入边界回归；使用隔离夹具。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
import { test } from 'node:test'
import { createHash } from 'node:crypto'
import assert from 'node:assert/strict'
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync, existsSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { applyRootPatch, prepareWin7Go, toolchainLock } from './win7-toolchain.mjs'

function scratch(t) {
  const directory = mkdtempSync(join(tmpdir(), 'monkeyai-toolchain-test-'))
  t.after(() => rmSync(directory, { recursive: true, force: true }))
  return directory
}

test('a local SDK archive cannot bypass the locked checksum', async t => {
  const directory = scratch(t), archive = join(directory, 'invalid.zip')
  writeFileSync(archive, 'not the locked SDK')
  await assert.rejects(prepareWin7Go({ cache: join(directory, 'cache'), localArchive: archive }), /checksum mismatch/)
})

test('an unknown SDK source or modified patch fails before any source replacement', t => {
  const directory = scratch(t), source = join(directory, 'src/os')
  mkdirSync(source, { recursive: true })
  writeFileSync(join(source, 'removeall_at.go'), 'foreign source')
  writeFileSync(join(source, 'removeall_noat.go'), 'preserve this file')
  assert.throws(() => applyRootPatch(directory), /Unexpected Go source/)
  assert.equal(readFileSync(join(source, 'removeall_noat.go'), 'utf8'), 'preserve this file')
  assert.equal(existsSync(join(source, 'root_removeall_win7_windows.go')), false)
  assert.throws(() => applyRootPatch(directory, { ...toolchainLock, rootPatch: { ...toolchainLock.rootPatch, sha256: 'invalid' } }), /patch checksum mismatch/)
})

test('Go overlay accepts CRLF inputs and patch text while preserving exact generated LF bytes', t => {
  const hash = text => createHash('sha256').update(text).digest('hex')
  const at = '// fixture\n//go:build unix\npackage os\n\nfunc removeAllFrom() {}\n'
  const noat = '// fixture\n//go:build windows\npackage os\n\nfunc removeAll() {}\n\nfunc rootRemoveAll() {}\n'
  const expected = {
    'src/os/removeall_noat.go': '// fixture\n//go:build windows\npackage os\n\nfunc removeAll() {}\n',
    'src/os/root_removeall_win7_windows.go': '// fixture\n//go:build windows\n\npackage os\n\nimport (\n\t"io"\n\t"syscall"\n)\n\nfunc removeAllFrom() {}\n',
    'src/os/root_removeall_noat_compat.go': '// fixture\n//go:build (js && wasm) || plan9\n\npackage os\n\nimport "syscall"\n\nfunc rootRemoveAll() {}\n',
  }
  const lock = { ...toolchainLock, rootPatch: { ...toolchainLock.rootPatch,
    inputs: { 'src/os/removeall_at.go': hash(at), 'src/os/removeall_noat.go': hash(noat) },
    outputs: Object.fromEntries(Object.entries(expected).map(([path, text]) => [path, hash(text)])),
  } }
  const patch = readFileSync(new URL('../build/toolchains/' + lock.rootPatch.source, import.meta.url), 'utf8').replaceAll('\r\n', '\n')
  for (const eol of ['\n', '\r\n']) {
    const directory = scratch(t)
    mkdirSync(join(directory, 'src/os'), { recursive: true })
    writeFileSync(join(directory, 'src/os/removeall_at.go'), at.replaceAll('\n', eol))
    writeFileSync(join(directory, 'src/os/removeall_noat.go'), noat.replaceAll('\n', eol))
    assert.throws(() => applyRootPatch(directory, lock, patch + '// tampered'), /checksum mismatch/)
    applyRootPatch(directory, lock, patch.replaceAll('\n', eol))
    for (const [path, text] of Object.entries(expected)) assert.equal(readFileSync(join(directory, path), 'utf8'), text)
  }
})
