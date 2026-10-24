import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import test from 'node:test'
import { designMediaCsp } from '@monkeyai/host-bridge'

const policy = designMediaCsp([]).split(';').map(value => value.trim())

test('页面不再写 meta CSP，避免两套策略取交集', () => {
  const index = readFileSync(new URL('../index.html', import.meta.url), 'utf8')
  assert.doesNotMatch(index, /Content-Security-Policy/i)
})

test('app CSP allows original image previews from the local runtime without allowing arbitrary HTTP hosts', () => {
  const imageSources = policy.find(value => value.startsWith('img-src '))!.split(/\s+/).slice(1)
  assert.deepEqual(imageSources, ["'self'", 'data:', 'blob:', 'http://localhost:*', 'http://127.0.0.1:*', 'https://cdn.hailuoai.com', 'https://storage.baizhi.cloud', 'https://hub.monkeycode-ai.com', 'https://design-prompt.app.baizhi.cloud'])
})

test('app CSP allows blob images decoded from the local runtime and dropped media', () => {
  assert.match(policy.find(value => value.startsWith('img-src '))!, /\bblob:/)
  assert.match(policy.find(value => value.startsWith('media-src '))!, /\bblob:/)
  assert.match(policy.find(value => value.startsWith('media-src '))!, /http:\/\/localhost:\*/)
  assert.match(policy.find(value => value.startsWith('media-src '))!, /http:\/\/127\.0\.0\.1:\*/)
})

test('设计资源 origin 只进入 img/media/connect，不放开脚本', () => {
  const withOrigins = designMediaCsp(['https://hub.example.com/api/design', 'http://127.0.0.1:8080/x', 'ftp://bad', 'https://u:p@bad.example'])
  for (const directive of ['img-src', 'media-src', 'connect-src']) {
    const value = withOrigins.split(';').map(item => item.trim()).find(item => item.startsWith(`${directive} `))!
    assert.match(value, /https:\/\/hub\.example\.com/)
    assert.match(value, /http:\/\/127\.0\.0\.1:8080/)
    assert.doesNotMatch(value, /bad\.example/)
  }
  assert.equal(withOrigins.split(';').map(item => item.trim()).find(item => item.startsWith('script-src ')), "script-src 'self'")
  assert.equal(withOrigins.split(';').map(item => item.trim()).find(item => item.startsWith('default-src ')), "default-src 'self'")
  assert.doesNotMatch(withOrigins, /ftp:/)
})
