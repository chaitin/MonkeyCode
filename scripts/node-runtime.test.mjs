/**
 * [INPUT]: 依赖 Node 归档准备入口、锁文件和临时资源目录。
 * [OUTPUT]: 验证下载及缓存损坏时不覆盖旧产物，拒绝未知架构与缺失运行时；核验镜像地址推导与镜像失败后的官网回落。
 * [POS]: Linux Node 供应链失败回归；正常归档由发行步骤按摘要与架构核验。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, mkdirSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { nodeArchiveSources, nodeLock, nodeRuntimeProblems, prepareNodeRuntime } from './node-runtime.mjs'
import { packageCommands } from './package.mjs'

test('corrupt Node downloads and caches preserve existing runtime files', async t => {
  const root = mkdtempSync(join(tmpdir(), 'monkeyai-node-runtime-'))
  t.after(() => rmSync(root, { recursive: true, force: true }))
  const output = join(root, 'apps/desktop/resources/bin/linux-x64'), cache = join(root, 'cache')
  mkdirSync(output, { recursive: true })
  writeFileSync(join(output, 'monkeyai-node'), 'existing')
  let requested = 0
  const request = async url => {
    requested++
    assert.equal(String(url), nodeLock.baseUrl + nodeLock.assets.x64.archive)
    return new Response('corrupted archive')
  }
  await assert.rejects(prepareNodeRuntime(root, 'x64', { cache, request }), /归档摘要不符/)
  assert.equal(readFileSync(join(output, 'monkeyai-node'), 'utf8'), 'existing')
  assert.deepEqual(readdirSync(cache), [])
  writeFileSync(join(cache, nodeLock.assets.x64.archive), 'bad cache')
  await assert.rejects(prepareNodeRuntime(root, 'x64', { cache, request }), /缓存摘要不符/)
  assert.equal(requested, 1)
  assert.equal(readFileSync(join(output, 'monkeyai-node'), 'utf8'), 'existing')
  assert.deepEqual(readdirSync(cache), [nodeLock.assets.x64.archive])
  assert.throws(() => nodeRuntimeProblems(output, '../x64'), /没有锁定/)
  assert.match(nodeRuntimeProblems(output, 'x64').join('\n'), /摘要不符/)
  assert.match(nodeRuntimeProblems(output, 'arm64').join('\n'), /架构不符/)
})

test('only Linux packaging prepares the independent Node for the selected architecture', () => {
  for (const os of ['mac', 'win', 'linux']) for (const arch of ['x64', 'arm64']) {
    const commands = packageCommands('/project', { os, arch })
    const node = commands.filter(command => command.label === '准备独立 Node')
    assert.equal(node.length, os === 'linux' ? 1 : 0)
    if (node.length) assert.deepEqual(node[0].args.slice(-2), ['--arch', arch])
  }
})

test('Node 归档地址：没配镜像只走官网，配了镜像先镜像后官网', () => {
  const asset = nodeLock.assets.x64
  const official = nodeLock.baseUrl + asset.archive

  assert.deepEqual(nodeArchiveSources(asset, {}), [official])

  // 只到 dist 层：补上版本目录。
  assert.deepEqual(
    nodeArchiveSources(asset, { MONKEYAI_NODE_DIST_MIRROR: 'https://mirror.example/nodejs/dist' }),
    [`https://mirror.example/nodejs/dist/v${nodeLock.version}/` + asset.archive, official],
  )
  // 已经带版本目录：直接用，不再叠加。
  assert.deepEqual(
    nodeArchiveSources(asset, { MONKEYAI_NODE_DIST_MIRROR: `https://mirror.example/nodejs/dist/v${nodeLock.version}/` }),
    [`https://mirror.example/nodejs/dist/v${nodeLock.version}/` + asset.archive, official],
  )
  // 非法值忽略，退回官网。
  for (const value of ['not a url', 'ftp://mirror.example/node/']) {
    assert.deepEqual(nodeArchiveSources(asset, { MONKEYAI_NODE_DIST_MIRROR: value }), [official])
  }
  // 与包管理器的 registry 无关：那个说的是包，不是 Node 发行包。
  assert.deepEqual(
    nodeArchiveSources(asset, { NPM_CONFIG_REGISTRY: 'https://repo.huaweicloud.com/repository/npm/' }),
    [official],
  )
})

test('镜像下载失败后回落到官网，摘要不符也不会落进缓存', async t => {
  const root = mkdtempSync(join(tmpdir(), 'monkeyai-node-runtime-'))
  t.after(() => rmSync(root, { recursive: true, force: true }))
  const output = join(root, 'apps/desktop/resources/bin/linux-x64'), cache = join(root, 'cache')
  mkdirSync(output, { recursive: true })
  const requested = []
  const mirror = 'https://mirror.example/nodejs/dist/'
  const request = async url => {
    requested.push(String(url))
    if (String(url).startsWith(mirror)) throw new Error('connect timeout')
    return new Response('corrupted archive')
  }
  await assert.rejects(
    prepareNodeRuntime(root, 'x64', { cache, request, environment: { MONKEYAI_NODE_DIST_MIRROR: mirror } }),
    /Node 下载失败[\s\S]*mirror\.example[\s\S]*摘要不符/,
  )
  assert.deepEqual(requested, [
    mirror + `v${nodeLock.version}/` + nodeLock.assets.x64.archive,
    nodeLock.baseUrl + nodeLock.assets.x64.archive,
  ])
  assert.deepEqual(readdirSync(cache), [])
})
