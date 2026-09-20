import { test } from 'node:test'
import assert from 'node:assert/strict'
import { newerBrowserState } from '../src/services/browser/state.ts'
import { browserBlockingStep, browserSteps } from '../src/features/browser-control/steps.ts'

test('delayed status from the previous runtime cannot restore its browser connection', () => {
  const old = { instance: 'old', stateVersion: 8 }
  const current = { instance: 'new', stateVersion: 10 }
  assert.equal(newerBrowserState(old, current), current)
  assert.equal(newerBrowserState(current, old), current)
})

test('session state must belong to the current host instance, even before the first query completes', () => {
  const old = { instance: 'old', stateVersion: 100 }
  const current = { instance: 'new', stateVersion: 101 }
  assert.equal(newerBrowserState(null, old, 'new'), null)
  assert.equal(newerBrowserState(null, current, 'new'), current)
  assert.equal(newerBrowserState(current, { ...current, stateVersion: 99 }, 'new'), current)
})

test('setup names exactly one open step, and a later step is never complete before an earlier one', () => {
  const status = { available: false, instance: '', stateVersion: 0, connections: [], extensionId: '', registered: false }
  const connection = { id: 'c1', installationId: 'i1', browser: 'Chrome', version: '1', connectedAt: 0, protocol: 3, tools: [] as never[] }
  assert.equal(browserBlockingStep(status), 'native')
  assert.equal(browserBlockingStep({ ...status, registered: true }), 'extension')
  // Connecting the extension is the whole of the setup; nothing else is pending.
  assert.equal(browserBlockingStep({ ...status, registered: true, connections: [connection] }), null)
  assert.deepEqual(browserSteps({ ...status, registered: true, connections: [connection] }).map(step => [step.id, step.done]), [['native', true], ['extension', true]])
  const partial = browserSteps({ ...status, connections: [connection] })
  assert.deepEqual(partial.map(step => [step.id, step.done, step.reachable]), [['native', false, true], ['extension', false, false]])
  assert.equal(partial.filter(step => step.blocking).map(step => step.id).join(), 'native')
})
