import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import test from 'node:test'

const index = readFileSync(new URL('../index.html', import.meta.url), 'utf8')

test('app CSP allows original image previews from the local runtime without allowing arbitrary HTTP hosts', () => {
  const imageSources = (index.match(/img-src([^;]*)/)?.[1] ?? '').trim().split(/\s+/)
  assert.deepEqual(imageSources, ["'self'", 'data:', 'blob:', 'http://localhost:*', 'http://127.0.0.1:*', 'https://storage.baizhi.cloud'])
})

test('app CSP allows blob images decoded from the local runtime and dropped media', () => {
  const imageSources = index.match(/img-src([^;]*)/)?.[1] ?? ''
  assert.match(imageSources, /\bblob:/)
  const mediaSources = index.match(/media-src([^;]*)/)?.[1] ?? ''
  assert.match(mediaSources, /\bblob:/)
  assert.match(mediaSources, /http:\/\/localhost:\*/)
  assert.match(mediaSources, /http:\/\/127\.0\.0\.1:\*/)
})
