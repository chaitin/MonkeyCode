import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import test from 'node:test'

const index = readFileSync(new URL('../index.html', import.meta.url), 'utf8')

test('app CSP allows dropped media and runtime workspace file URLs', () => {
  const mediaSources = index.match(/media-src([^;]*)/)?.[1] ?? ''
  assert.match(mediaSources, /\bblob:/)
  assert.match(mediaSources, /http:\/\/localhost:\*/)
  assert.match(mediaSources, /http:\/\/127\.0\.0\.1:\*/)
})
