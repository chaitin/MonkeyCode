/**
 * [INPUT]: 依赖运行时环境准备函数。
 * [OUTPUT]: 验证鸿蒙上补 OHMYAGENT_SHELL、其它平台原样返回。
 * [POS]: 引擎 shell 解析的回归；鸿蒙只有 toybox 的 /bin/sh，按 PATH 找 bash/sh 会落空。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { OHOS_SHELL, runtimeEnv, runtimeSpawnEnv } from '../src/main/runtime-env.ts'

test('runtimeEnv leaves other platforms untouched', () => {
  assert.equal(runtimeEnv({ PATH: '/bin' }), undefined)
  assert.deepEqual(runtimeSpawnEnv(), {})
})

test('runtimeEnv points the engine at the real toybox sh on ohos', () => {
  const platform = process.platform
  Object.defineProperty(process, 'platform', { value: 'ohos', configurable: true })
  try {
    const env = { PATH: '/bin' }
    assert.equal(OHOS_SHELL, '/system/bin/sh', '/bin is a symlink into a directory the sandbox cannot read')
    assert.deepEqual(runtimeEnv(env), { PATH: '/bin', OHMYAGENT_SHELL: '/system/bin/sh' })
    assert.equal('OHMYAGENT_SHELL' in env, false, 'the caller env must not be mutated')
    assert.equal(runtimeEnv({ OHMYAGENT_SHELL: '/custom/sh' }).OHMYAGENT_SHELL, '/custom/sh')
    assert.deepEqual(runtimeSpawnEnv(), { env: { ...process.env, OHMYAGENT_SHELL: '/system/bin/sh' } })
  } finally {
    Object.defineProperty(process, 'platform', { value: platform, configurable: true })
  }
})
