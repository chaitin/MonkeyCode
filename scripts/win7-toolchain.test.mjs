/**
 * [INPUT]: 依赖固定 Librazy SDK 归档、兼容源码摘要与工具链来源校验。
 * [OUTPUT]: 验证损坏下载、源码篡改、旧 SDK 和混合来源均被拒绝。
 * [POS]: Win7 工具链边界回归；使用隔离夹具，不执行未知编译器。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { prepareWin7Go, toolchainLock, sha256, verifyWin7GoSources, win7GoProvenance, verifyWin7GoProvenance } from './win7-toolchain.mjs'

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

test('a cached SDK archive is revalidated before it can be extracted or executed', async t => {
  const cache = scratch(t)
  for (const asset of Object.values(toolchainLock.assets)) writeFileSync(join(cache, `${asset.sha256}.${asset.format}`), 'damaged cache')
  await assert.rejects(prepareWin7Go({ cache }), /Cached Go SDK checksum mismatch/)
})

test('SDK source checks normalize CRLF without rewriting archive contents', t => {
  const source = '// fixture\npackage os\n'
  const path = 'src/os/root_openat.go'
  for (const eol of ['\n', '\r\n']) {
    const directory = scratch(t), file = join(directory, path)
    mkdirSync(dirname(file), { recursive: true })
    const original = source.replaceAll('\n', eol)
    writeFileSync(file, original)
    verifyWin7GoSources(directory, { [path]: sha256(source) })
    assert.equal(readFileSync(file, 'utf8'), original)
    writeFileSync(file, original + '// changed\n')
    assert.throws(() => verifyWin7GoSources(directory, { [path]: sha256(source) }), /Unexpected Win7 Go SDK source/)
    assert.equal(readFileSync(file, 'utf8'), original + '// changed\n')
  }
})

test('all locked build hosts have complete, verifiable SDK provenance', () => {
  assert.equal(Object.keys(toolchainLock.assets).length, 5)
  for (const host of Object.keys(toolchainLock.assets)) verifyWin7GoProvenance(win7GoProvenance(host), 'fixture')
  for (const host of ['unknown', 'toString', '__proto__']) assert.throws(() => win7GoProvenance(host), /No locked Win7 Go SDK/)
})

for (const [name, change] of [
  ['old repository', record => { record.repository = 'XTLS/go-win7' }],
  ['old compiler', record => { record.version = '1.27.1' }],
  ['different release', record => { record.release = 'v1.27.3-2' }],
  ['different source revision', record => { record.revision = '0'.repeat(40) }],
  ['another host archive', record => { record.archiveSha256 = toolchainLock.assets['windows-amd64'].sha256 }],
  ['missing source checks', record => { delete record.sourceFiles }],
  ['changed rooted implementation', record => { record.sourceFiles['src/os/root_openat.go'] = 'changed' }],
  ['different target', record => { record.target.GOARCH = 'arm64' }],
  ['legacy patch record', record => { record.rootPatchSha256 = 'old-patch' }],
]) {
  test(`${name} cannot pass package provenance checks`, () => {
    const record = structuredClone(win7GoProvenance('darwin-arm64'))
    change(record)
    assert.throws(() => verifyWin7GoProvenance(record, 'fixture'), /provenance mismatch/)
  })
}
