/**
 * [INPUT]: 依赖固定 Go 归档、摘要、Root 删除及上游 Openat 兼容补丁。
 * [OUTPUT]: 验证win7-toolchain的校验失败与边界行为。
 * [POS]: 固定工具链与输入边界回归；使用隔离夹具。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
import { test } from 'node:test'
import { createHash } from 'node:crypto'
import assert from 'node:assert/strict'
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync, existsSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { applyOpenatPatch, applyRootPatch, prepareWin7Go, toolchainLock } from './win7-toolchain.mjs'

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

function openatFixture(t, eol = '\n') {
  const directory = scratch(t)
  const file = 'src/internal/syscall/windows/at_windows.go'
  const source = 'package windows\n\nconst fallback = false\n'
  const output = source.replace('false', 'true')
  const patch = `diff --git a/${file} b/${file}\n--- a/${file}\n+++ b/${file}\n@@ -1,3 +1,3 @@\n package windows\n \n-const fallback = false\n+const fallback = true\n`
  const hash = value => createHash('sha256').update(value).digest('hex')
  const lock = { openatPatch: { sha256: hash(patch), inputs: { [file]: hash(source) }, outputs: { [file]: hash(output) } } }
  mkdirSync(dirname(join(directory, file)), { recursive: true })
  writeFileSync(join(directory, file), source.replaceAll('\n', eol))
  return { directory, file, source, output, patch, lock }
}

test('Openat backport verifies the complete output and normalizes CRLF on Windows builders', t => {
  for (const eol of ['\n', '\r\n']) {
    const f = openatFixture(t, eol)
    applyOpenatPatch(f.directory, f.lock, f.patch.replaceAll('\n', eol))
    assert.equal(readFileSync(join(f.directory, f.file), 'utf8'), f.output)
  }
})

test('Openat backport rejects altered patches, sources and outputs without overwriting the SDK', t => {
  for (const failure of ['patch', 'source', 'output']) {
    const f = openatFixture(t)
    const original = failure === 'source' ? f.source + '// foreign source\n' : f.source
    writeFileSync(join(f.directory, f.file), original)
    if (failure === 'output') f.lock.openatPatch.outputs[f.file] = 'invalid'
    assert.throws(() => applyOpenatPatch(f.directory, f.lock, f.patch + (failure === 'patch' ? '// changed\n' : '')), /checksum mismatch|Unexpected Go source|Unexpected generated Go Openat patch/)
    assert.equal(readFileSync(join(f.directory, f.file), 'utf8'), original)
  }
})

test('the checked-in upstream Openat patch matches its lock', () => {
  const patch = readFileSync(new URL('../build/toolchains/' + toolchainLock.openatPatch.source, import.meta.url), 'utf8').replaceAll('\r\n', '\n')
  assert.equal(createHash('sha256').update(patch).digest('hex'), toolchainLock.openatPatch.sha256)
})
