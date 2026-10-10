import { test } from 'node:test'
import assert from 'node:assert/strict'
import { createSourceLoader } from './helpers/load-source.ts'

const loader = createSourceLoader({})
const { guardWebPreview } = loader.load(loader.source('pages/guard-web-preview.ts'))

test('web preview fits the window width and stays vertically scrollable', () => {
  const guarded = guardWebPreview('<html><head></head><body><main style="width:1440px;height:900px;overflow:hidden">page</main></body></html>')
  assert.match(guarded, /name="viewport"/)
  assert.match(guarded, /data-monkeyai-responsive-guard/)
  assert.match(guarded, /overflow:auto!important/)
  assert.match(guarded, /document\.documentElement/)
  assert.match(guarded, /window\.innerWidth/)
  assert.match(guarded, /overflow-y','auto'/)
  assert.doesNotMatch(guarded, /overflowY='hidden'/)
})

test('an authored viewport is kept and the fit guard is still injected', () => {
  const guarded = guardWebPreview('<html><head><meta name="viewport" content="width=device-width, initial-scale=1"></head><body>page</body></html>')
  assert.equal(guarded.match(/name="viewport"/g)?.length, 1)
  assert.match(guarded, /data-monkeyai-responsive-guard/)
})
