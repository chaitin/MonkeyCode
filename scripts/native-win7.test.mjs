/**
 * [INPUT]: 依赖 WinPTY 锁文件、PE 解析与隔离临时目录。
 * [OUTPUT]: 验证 runtime 的 WinPTY 目录混入其它文件或许可被替换时不能通过门禁。
 * [POS]: Win7 原生资源边界；不下载归档，不改写工作区。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, writeFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { inspectRuntimeWinpty, nativeLock, nativeTarballUrl } from './native-win7.mjs'

test('the runtime WinPTY directory holds only its DLL, agent and license, and a substituted license is rejected', t => {
  const directory = mkdtempSync(join(tmpdir(), 'monkeyai-winpty-lock-'))
  t.after(() => rmSync(directory, { recursive: true, force: true }))
  for (const name of ['winpty.dll', 'winpty-agent.exe', 'LICENSE']) writeFileSync(join(directory, name), 'substituted ' + name)
  // 旧 Node 绑定不能再混进 runtime 资源
  writeFileSync(join(directory, 'pty.node'), 'legacy addon')
  assert.throws(() => inspectRuntimeWinpty(directory), /only its DLL, agent and license/)
  rmSync(join(directory, 'pty.node'))
  assert.throws(() => inspectRuntimeWinpty(directory), /license checksum mismatch/)
})

test('npm registry 镜像只替换 origin，路径与 integrity 不变', () => {
  assert.equal(nativeTarballUrl({}), 'https://registry.npmjs.org/node-pty/-/node-pty-1.1.0.tgz')
  assert.equal(
    nativeTarballUrl({ NPM_CONFIG_REGISTRY: 'https://registry.npmmirror.com' }),
    'https://registry.npmmirror.com/node-pty/-/node-pty-1.1.0.tgz'
  )
  assert.equal(
    nativeTarballUrl({ npm_config_registry: 'https://registry.npmmirror.com/' }),
    'https://registry.npmmirror.com/node-pty/-/node-pty-1.1.0.tgz'
  )
  // 带路径前缀的镜像必须保留前缀：new URL(pathname, base) 会把它丢掉，拿到 200 + HTML 而不是 tarball。
  assert.equal(
    nativeTarballUrl({ NPM_CONFIG_REGISTRY: 'https://repo.huaweicloud.com/repository/npm/' }),
    'https://repo.huaweicloud.com/repository/npm/node-pty/-/node-pty-1.1.0.tgz'
  )
  assert.equal(
    nativeTarballUrl({ NPM_CONFIG_REGISTRY: 'https://mirrors.cloud.tencent.com/npm' }),
    'https://mirrors.cloud.tencent.com/npm/node-pty/-/node-pty-1.1.0.tgz'
  )
  // 非法地址回落到锁文件里的官方 URL，不让坏配置把构建打挂
  assert.equal(nativeTarballUrl({ NPM_CONFIG_REGISTRY: 'not a url' }), 'https://registry.npmjs.org/node-pty/-/node-pty-1.1.0.tgz')
})

test('the lock covers only the runtime WinPTY binaries', () => {
  assert.deepEqual(Object.keys(nativeLock.files).sort(), ['winpty-agent.exe', 'winpty.dll'])
  assert.deepEqual(Object.keys(nativeLock.unsignedPayloadSha256).sort(), ['winpty-agent.exe', 'winpty.dll'])
})
