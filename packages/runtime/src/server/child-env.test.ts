import { test } from 'node:test'
import assert from 'node:assert/strict'
import { delimiter } from 'node:path'
import { loginShellPath, resetLoginShellPath, stripRuntimeSecrets, unionPath } from './child-env.ts'

test('unionPath keeps the current order and only appends directories the process lacks', () => {
  const sep = delimiter
  assert.equal(unionPath(['/usr/bin', '/bin'].join(sep), ['/opt/homebrew/bin', '/usr/bin', '', '/bin', '/home/me/.nvm/bin'].join(sep)), ['/usr/bin', '/bin', '/opt/homebrew/bin', '/home/me/.nvm/bin'].join(sep))
  assert.equal(unionPath('', ['/a', '/b'].join(sep)), ['/a', '/b'].join(sep))
  assert.equal(unionPath('/a', ''), '/a')
})

test('runtime credentials never reach a child environment', () => {
  const env = stripRuntimeSecrets({ PATH: '/bin', MONKEYAI_DATA_KEY: 'k', MONKEYAI_ACCESS_TOKEN: 't', MONKEYAI_MEDIA_API_KEY: 'm', MONKEYAI_MEDIA_BASE_URL: 'u', KEEP: 'yes' })
  assert.deepEqual(env, { PATH: '/bin', KEEP: 'yes' })
})

test('login shell PATH capture is best-effort and cached', async () => {
  resetLoginShellPath()
  const first = loginShellPath()
  assert.equal(loginShellPath(), first, 'the same promise is reused')
  const value = await first
  if (process.platform === 'win32' || !process.env.SHELL) assert.equal(value, null)
  else assert.ok(value === null || typeof value === 'string')
  resetLoginShellPath()
})
