/**
 * [INPUT]: 依赖 aliyun-cli 安装模块与本地假下载源。
 * [OUTPUT]: 验证资产名推导、版本固定、校验和提取、缓存复用与校验失败时拒绝安装。
 * [POS]: OSS 上传工具准备的回归；版本漂移或跳过校验都会让上传行为悄悄失配。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { CLI_VERSION, cliAsset, cliExecutable, expectedChecksum, installCli, releaseBase } from './aliyun-cli.mjs'

function directory(t) {
  const dir = mkdtempSync(join(tmpdir(), 'monkeyai-aliyun-cli-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  return dir
}

test('版本固定在 3.5.1，各平台的资产名与发行包一致', () => {
  assert.equal(CLI_VERSION, '3.5.1')
  // 这些名字来自 aliyun-cli 的 release 资产列表，改名会让下载 404
  assert.equal(cliAsset('linux', 'x64'), 'aliyun-cli-linux-3.5.1-amd64.tgz')
  assert.equal(cliAsset('linux', 'arm64'), 'aliyun-cli-linux-3.5.1-arm64.tgz')
  assert.equal(cliAsset('darwin', 'arm64'), 'aliyun-cli-macosx-3.5.1-arm64.tgz')
  assert.equal(cliAsset('darwin', 'x64'), 'aliyun-cli-macosx-3.5.1-amd64.tgz')
  // Windows 只有 amd64 发行包
  assert.equal(cliAsset('win32', 'x64'), 'aliyun-cli-windows-3.5.1-amd64.zip')
  assert.equal(cliAsset('win32', 'arm64'), 'aliyun-cli-windows-3.5.1-amd64.zip')
  assert.throws(() => cliAsset('freebsd', 'x64'), /不支持的平台/)
  assert.equal(cliExecutable('win32'), 'aliyun.exe')
  assert.equal(cliExecutable('linux'), 'aliyun')
  assert.equal(releaseBase(), 'https://github.com/aliyun/aliyun-cli/releases/download/v3.5.1')
})

test('校验和必须能从清单里取到，取不到就报错而不是跳过', () => {
  const shasums = `${'a'.repeat(64)}  aliyun-cli-linux-3.5.1-amd64.tgz\n${'b'.repeat(64)}  aliyun-cli-windows-3.5.1-amd64.zip\n`
  assert.equal(expectedChecksum(shasums, 'aliyun-cli-linux-3.5.1-amd64.tgz'), 'a'.repeat(64))
  assert.throws(() => expectedChecksum(shasums, 'aliyun-cli-linux-3.5.1-arm64.tgz'), /校验清单里没有/)
  assert.throws(() => expectedChecksum('nothash  aliyun-cli-linux-3.5.1-amd64.tgz\n', 'aliyun-cli-linux-3.5.1-amd64.tgz'), /哈希不合法/)
})

test('安装后写出可执行文件并记录版本，再次调用直接复用', async t => {
  const { createHash } = await import('node:crypto')
  const dir = directory(t)
  const archive = Buffer.from('fake archive')
  const matchHash = createHash('sha256').update(archive).digest('hex')
  const shasums = `${matchHash}  aliyun-cli-linux-3.5.1-amd64.tgz\n`
  const fetcher = url => String(url).includes('SHASUMS256')
    ? Promise.resolve(new Response(shasums, { status: 200 }))
    : Promise.resolve(new Response(archive, { status: 200 }))
  // 模拟解压：断言调用的是 tgz 解压，并把可执行文件落到安装目录
  const extracted = (command, args) => {
    assert.equal(command, 'tar')
    assert.deepEqual(args.slice(0, 2), ['-xzf', args[1]], 'tgz 用 -xzf')
    assert.equal(args.at(-2), '-C')
    assert.equal(args.at(-1), dir)
    writeFileSync(join(dir, 'aliyun'), '#!/bin/sh\n')
    return { status: 0 }
  }

  const installed = await installCli({ platform: 'linux', arch: 'x64', installDirectory: dir, fetcher, run: extracted, log: () => {} })
  assert.equal(installed, join(dir, 'aliyun'))
  assert.ok(existsSync(installed))
  assert.equal(readFileSync(join(dir, 'VERSION'), 'utf8').trim(), CLI_VERSION)

  // 复用：第二次不能再触发下载
  const reused = await installCli({ platform: 'linux', arch: 'x64', installDirectory: dir, fetcher: () => { throw new Error('不该下载') }, log: () => {} })
  assert.equal(reused, installed)
})

test('哈希不符时拒绝安装，并把可疑归档清掉', async t => {
  const dir = directory(t)
  const shasums = `${'0'.repeat(64)}  aliyun-cli-linux-3.5.1-amd64.tgz\n`
  const fetcher = url => String(url).includes('SHASUMS256')
    ? Promise.resolve(new Response(shasums, { status: 200 }))
    : Promise.resolve(new Response('tampered', { status: 200 }))
  await assert.rejects(installCli({ platform: 'linux', arch: 'x64', installDirectory: dir, fetcher, run: () => ({ status: 0 }), log: () => {} }), /校验失败/)
  assert.equal(existsSync(join(dir, 'aliyun')), false)
  assert.equal(existsSync(join(dir, 'VERSION')), false, '校验没过就不能留下版本标记')
})

test('下载失败会带上 URL 与状态码，便于排查', async t => {
  const dir = directory(t)
  const fetcher = () => Promise.resolve(new Response('nope', { status: 503 }))
  await assert.rejects(installCli({ platform: 'linux', arch: 'x64', installDirectory: dir, fetcher, log: () => {} }), /HTTP 503/)
})
