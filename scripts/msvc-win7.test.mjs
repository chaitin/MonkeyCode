/**
 * [INPUT]: 依赖 SDK 来源与缓存校验器、临时微软清单夹具。
 * [OUTPUT]: 验证修改安装包、伪造来源和跨目录符号链接均被拒绝。
 * [POS]: Win7 交叉构建输入边界回归；夹具不替代实际编译或目标机运行。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
import test from 'node:test'
import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { mkdtempSync, mkdirSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { inspectCrossMsvc, msvcLock, msvcLockSha256, sdkTreeHash, verifySdkCache } from './msvc-win7.mjs'

const hash = data => createHash('sha256').update(data).digest('hex')
function directory(t) {
  const path = mkdtempSync(join(tmpdir(), 'win7-sdk-'))
  t.after(() => rmSync(path, { recursive: true, force: true }))
  return path
}

test('SDK 缓存校验实际摘要，并要求安装包来源出现在固定清单中', t => {
  const cache = directory(t), data = Buffer.from('SDK fixture')
  const payload = { file: 'headers.cab', url: 'https://download.microsoft.com/headers.cab', sha256: hash(data) }
  const manifest = JSON.stringify({ packages: [{ payloads: [{ ...payload, sha256: payload.sha256.toUpperCase() }] }] })
  const lock = { channel: { sha256: hash('channel') }, manifest: { cacheFile: 'packages.vsman', sha256: hash(manifest) }, payloads: [payload] }
  mkdirSync(join(cache, 'dl'))
  writeFileSync(join(cache, 'channel.json'), 'channel')
  writeFileSync(join(cache, 'dl/packages.vsman'), manifest)
  writeFileSync(join(cache, 'dl/headers.cab'), data)
  assert.doesNotThrow(() => verifySdkCache(cache, lock))
  assert.throws(() => verifySdkCache(cache, { ...lock, payloads: [{ ...payload, url: 'https://unrelated.test/headers.cab' }] }), /official Microsoft manifest/)
  writeFileSync(join(cache, 'dl/headers.cab'), 'changed')
  assert.throws(() => verifySdkCache(cache, lock), /checksum mismatch/)
})

test('SDK 指纹包含文件与链接；链接不得越过 SDK 根目录', { skip: process.platform === 'win32' }, t => {
  const cache = directory(t), sdk = join(cache, 'sdk')
  mkdirSync(sdk); writeFileSync(join(sdk, 'header.h'), 'header')
  const original = sdkTreeHash(sdk)
  symlinkSync('header.h', join(sdk, 'Header.h.link'))
  assert.notEqual(sdkTreeHash(sdk), original)
  writeFileSync(join(cache, 'outside.h'), 'outside')
  symlinkSync('../outside.h', join(sdk, 'escaped.h'))
  assert.throws(() => sdkTreeHash(sdk), /escapes/)
})

test('交叉编译记录必须匹配固定 SDK、清单和工具摘要', () => {
  const record = { kind:'llvm-msvc-cross',sdkVersion:msvcLock.sdk,crtVersion:msvcLock.crt,sdkLockSha256:msvcLockSha256,manifestSha256:msvcLock.manifest.sha256,xwinVersion:msvcLock.xwin,sdkTreeSha256:hash('sdk'),clangSha256:hash('clang'),linkerSha256:hash('lld'),manifestToolSha256:hash('mt') }
  assert.equal(inspectCrossMsvc(record), record)
  for (const key of ['sdkVersion','crtVersion','sdkLockSha256','manifestSha256','xwinVersion','clangSha256','linkerSha256','manifestToolSha256']) assert.throws(() => inspectCrossMsvc({ ...record, [key]: 'unknown' }), /provenance/)
})
