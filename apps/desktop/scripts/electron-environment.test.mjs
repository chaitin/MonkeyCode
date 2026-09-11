import { test } from 'node:test'
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { electronEnvironment } from './electron-environment.mjs'

test('Electron child processes receive no run-as-node variable, including empty values and Windows casing variants', () => {
  for (const value of ['', '0', '1']) {
    const source = { ...process.env, ELECTRON_RUN_AS_NODE: value, electron_run_as_node: value, Electron_Run_As_Node: value, MONKEYAI_SMOKE_ENV_TEST: 'preserved' }
    const original = { ...source }
    const output = execFileSync(process.execPath, ['-e', `console.log(JSON.stringify({
      flags: Object.keys(process.env).filter(key => key.toUpperCase() === 'ELECTRON_RUN_AS_NODE'),
      fixture: process.env.MONKEYAI_SMOKE_ENV_TEST
    }))`], { env: electronEnvironment(source), encoding: 'utf8' })
    assert.deepEqual(JSON.parse(output), { flags: [], fixture: 'preserved' })
    assert.deepEqual(source, original)
  }
})
