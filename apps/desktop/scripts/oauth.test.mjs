import { test } from 'node:test'
import assert from 'node:assert/strict'
import { createRequire } from 'node:module'
import { readFileSync } from 'node:fs'

const require = createRequire(import.meta.url)
const ts = require('typescript')
const code = ts.transpileModule(readFileSync(new URL('../src/main/oauth.ts', import.meta.url), 'utf8'), { compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 } }).outputText
const deferred = () => { let resolve; const promise = new Promise(accept => { resolve = accept }); return { promise, resolve } }
const metadata = server => Response.json({ authorization_endpoint: `${server}/oauth/authorize`, token_endpoint: `${server}/oauth/token`, revocation_endpoint: `${server}/oauth/revoke` })
const tokenResponse = () => Response.json({ access_token: 'fixture-access', refresh_token: 'fixture-refresh', expires_in: 1800 })

function fixture(t, intercept = () => undefined) {
  const opened = [], calls = [], waiting = []
  const electron = {
    app: { focus: () => {} }, BrowserWindow: { getAllWindows: () => [] },
    shell: { openExternal: async url => { opened.push(new URL(url)); waiting.shift()?.resolve(opened.at(-1)) } },
  }
  const fetchFixture = async (url, options) => {
    calls.push({ url, options })
    const response = intercept(url, options)
    if (response !== undefined) return response
    const parsed = new URL(url)
    if (parsed.pathname.startsWith('/.well-known/')) return metadata(parsed.origin)
    if (parsed.pathname === '/oauth/token') return tokenResponse()
    if (parsed.pathname === '/api/v1/me') return Response.json({ id: 'fixture-user', name: 'Fixture' })
    assert.fail(`unexpected fixture request: ${url}`)
  }
  const module = { exports: {} }
  new Function('require', 'exports', 'module', 'fetch', 'process', code)(id => {
    if (id === 'electron') return electron
    if (id === './oauth-page') return { successPage: () => '<p>ok</p>', errorPage: () => '<p>error</p>' }
    return require(id)
  }, module.exports, module, fetchFixture, { env: {} })
  const api = module.exports
  t.after(() => api.cancelLogin())
  const nextBrowser = () => { const next = deferred(); waiting.push(next); return next.promise }
  const callback = async authorize => {
    const url = new URL(authorize.searchParams.get('redirect_uri'))
    url.searchParams.set('state', authorize.searchParams.get('state'))
    url.searchParams.set('code', 'fixture-code')
    const response = await fetch(url, { signal: AbortSignal.timeout(3000) })
    assert.equal(response.status, 200)
    await response.text()
  }
  return { api, opened, calls, nextBrowser, callback }
}

test('cancelling discovery aborts its request and a late metadata response never opens a browser', async t => {
  const discovery = deferred(), started = deferred()
  let signal
  const f = fixture(t, (url, options) => {
    if (url.includes('/.well-known/')) { signal = options.signal; started.resolve(); return discovery.promise }
  })
  const pending = f.api.loginWithBrowser('https://fixture.invalid')
  const rejected = assert.rejects(pending, error => error.code === 'cancelled')
  await started.promise
  f.api.cancelLogin()
  assert.equal(signal.aborted, true)
  discovery.resolve(metadata('https://fixture.invalid'))
  await rejected
  assert.equal(f.opened.length, 0)
  assert.equal(f.calls.length, 1)
})

test('a cancelled older discovery cannot open a browser or clear a newer login attempt', async t => {
  const first = deferred(), started = deferred()
  const f = fixture(t, url => {
    if (url.startsWith('https://first.invalid/.well-known/')) { started.resolve(); return first.promise }
  })
  const old = f.api.loginWithBrowser('https://first.invalid')
  const rejected = assert.rejects(old, error => error.code === 'cancelled')
  await started.promise
  const browser = f.nextBrowser()
  const current = f.api.loginWithBrowser('https://second.invalid')
  const authorize = await browser
  first.resolve(metadata('https://first.invalid'))
  await rejected
  assert.equal(f.opened.length, 1)
  await f.callback(authorize)
  const result = await current
  assert.equal(result.user.id, 'fixture-user')
  assert.equal(result.endpoints.token, 'https://second.invalid/oauth/token')
})

test('cancelling the callback phase closes the loopback listener', async t => {
  const f = fixture(t)
  const browser = f.nextBrowser()
  const pending = f.api.loginWithBrowser('https://fixture.invalid')
  const rejected = assert.rejects(pending, error => error.code === 'cancelled')
  const authorize = await browser
  f.api.cancelLogin()
  await rejected
  await assert.rejects(fetch(authorize.searchParams.get('redirect_uri'), { signal: AbortSignal.timeout(1000) }))
  assert.equal(f.calls.some(call => call.url.endsWith('/oauth/token')), false)
})

for (const phase of ['/oauth/token', '/api/v1/me']) {
  test(`cancelling ${phase} rejects a late response and never completes login`, async t => {
    const blocked = deferred(), started = deferred()
    let signal
    const f = fixture(t, (url, options) => {
      if (url.endsWith(phase)) { signal = options.signal; started.resolve(); return blocked.promise }
    })
    const browser = f.nextBrowser()
    const pending = f.api.loginWithBrowser('https://fixture.invalid')
    const rejected = assert.rejects(pending, error => error.code === 'cancelled')
    await f.callback(await browser)
    await started.promise
    f.api.cancelLogin()
    assert.equal(signal.aborted, true)
    blocked.resolve(phase === '/oauth/token' ? tokenResponse() : Response.json({ id: 'too-late' }))
    await rejected
    if (phase === '/oauth/token') assert.equal(f.calls.some(call => call.url.endsWith('/api/v1/me')), false)
  })
}

test('a callback carrying a foreign state is rejected without ending the pending login', async t => {
  const f = fixture(t)
  const browser = f.nextBrowser()
  const pending = f.api.loginWithBrowser('https://fixture.invalid')
  const authorize = await browser
  const stray = new URL(authorize.searchParams.get('redirect_uri'))
  stray.searchParams.set('state', 'not-this-login')
  stray.searchParams.set('code', 'stray-code')
  const response = await fetch(stray, { signal: AbortSignal.timeout(3000) })
  assert.equal(response.status, 400)
  await response.text()
  assert.equal(f.calls.some(call => call.url.endsWith('/oauth/token')), false, 'a stray code is never exchanged')
  await f.callback(authorize)
  const result = await pending
  assert.equal(result.user.id, 'fixture-user')
  assert.equal(f.calls.filter(call => call.url.endsWith('/oauth/token')).length, 1)
})

test('an already-cancelled account attempt never starts discovery', async t => {
  const f = fixture(t)
  const abort = new AbortController()
  abort.abort()
  await assert.rejects(f.api.loginWithBrowser('https://fixture.invalid', abort.signal), error => error.code === 'cancelled')
  assert.equal(f.calls.length, 0)
  assert.equal(f.opened.length, 0)
})
