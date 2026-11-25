import { test } from 'node:test'
import assert from 'node:assert/strict'
import { candidateReader, publishedStore, tagLister } from './publish-mobile-release.mjs'

/**
 * PROPFIND 的 multistatus 前缀由服务端自选（RFC 4918 未固定前缀），
 * 这段解析曾经写死字面 <D:…>，遇上 wsgidav/Cheroot 的 ns0 前缀就静默返回空列表，
 * 发布器随后报「WebDAV release/ 下没有可比对的 tag 目录，拒绝发布」。
 */
function lister(xml, { base = 'https://dav.example.invalid/artifacts/', status = 207 } = {}) {
  const seen = []
  const list = tagLister({ ARTIFACTS_WEBDAV: base }, async (url, options) => {
    seen.push({ url, method: options.method, depth: options.headers.Depth })
    return { status, bytes: Buffer.from(xml) }
  })
  return { tags: () => list().then(entries => entries.map(entry => entry.tag)), seen }
}

const open = (prefix, name) => '<' + (prefix ? prefix + ':' : '') + name + '>'
const close = (prefix, name) => '</' + (prefix ? prefix + ':' : '') + name + '>'

/** 一个 <response>：只有 href 与 getlastmodified，足够覆盖解析分支。 */
function entry(prefix, href, modified) {
  const props = open(prefix, 'getlastmodified') + modified + close(prefix, 'getlastmodified')
  return open(prefix, 'response') +
    open(prefix, 'href') + href + close(prefix, 'href') +
    open(prefix, 'propstat') + open(prefix, 'prop') + props + close(prefix, 'prop') + close(prefix, 'propstat') +
    close(prefix, 'response')
}

function multistatus(prefix, entries) {
  const ns = prefix ? ' xmlns:' + prefix + '="DAV:"' : ' xmlns="DAV:"'
  return '<?xml version="1.0" encoding="utf-8" ?>\n' +
    '<' + (prefix ? prefix + ':' : '') + 'multistatus' + ns + '>' +
    entries.join('') + close(prefix, 'multistatus')
}

const MODIFIED = 'Mon, 23 Nov 2026 03:30:33 GMT'
const HREFS = ['/artifacts/release/', '/artifacts/release/v26.1123.1/', '/artifacts/release/v26.1120.1/']

test('PROPFIND 前缀为 D、d、ns0 或无前缀时都能解析出 tag 目录', async () => {
  for (const prefix of ['D', 'd', 'ns0', '']) {
    const xml = multistatus(prefix, HREFS.map(href => entry(prefix, href, MODIFIED)))
    assert.deepEqual(await lister(xml).tags(), ['v26.1123.1', 'v26.1120.1'], '前缀 ' + (prefix || '(无)'))
  }
})

test('href 是绝对 URL 时按 pathname 比对，不因协议开头而漏掉', async () => {
  const xml = multistatus('D', [
    'https://dav.example.invalid/artifacts/release/',
    'https://dav.example.invalid/artifacts/release/v26.1123.1/',
  ].map(href => entry('D', href, MODIFIED)))
  assert.deepEqual(await lister(xml).tags(), ['v26.1123.1'])
})

test('只保留 release/ 的下一层，跳过集合自身、更深层级与路径外条目', async () => {
  const xml = multistatus('ns0', [
    '/artifacts/release/',
    '/artifacts/release/v26.1123.1/',
    '/artifacts/release/v26.1123.1/apk/',
    '/artifacts/release/.mobile-release-info/published.json',
    '/artifacts/elsewhere/v26.1120.1/',
  ].map(href => entry('ns0', href, MODIFIED)))
  // 深层路径与文件条目都按路径段判断，不会混进 tag 列表。
  assert.deepEqual(await lister(xml).tags(), ['v26.1123.1'])
})

test('Last-Modified 解析成 ISO，缺失时留空给上层兜底', async () => {
  const list = tagLister({ ARTIFACTS_WEBDAV: 'https://dav.example.invalid/artifacts/' }, async () => ({
    status: 207,
    bytes: Buffer.from(multistatus('ns0', [
      entry('ns0', '/artifacts/release/v26.1123.1/', MODIFIED),
      entry('ns0', '/artifacts/release/v26.1120.1/', ''),
    ])),
  }))
  assert.deepEqual(await list(), [
    { tag: 'v26.1123.1', lastModified: '2026-11-23T03:30:33.000Z' },
    { tag: 'v26.1120.1', lastModified: null },
  ])
})

test('空的 release/ 集合仍返回空数组，由上层拒绝发布', async () => {
  const xml = multistatus('ns0', [entry('ns0', '/artifacts/release/', MODIFIED)])
  assert.deepEqual(await lister(xml).tags(), [])
})

test('PROPFIND 使用配置根下的 release/ 并声明 Depth: 1', async () => {
  const probe = lister(multistatus('ns0', []))
  await probe.tags()
  assert.deepEqual(probe.seen, [
    { url: 'https://dav.example.invalid/artifacts/release/', method: 'PROPFIND', depth: '1' },
  ])
})

// ---------------------------------------------------------------------------
// 缺失文件的回落形态：有的部署把不存在的路径回落到站点首页（200 + text/html），
// 这与 404 同义；真正的损坏文件仍是 JSON 类型，必须继续 fail-closed。
// ---------------------------------------------------------------------------

const BASE = 'https://dav.example.invalid/artifacts/'
const HOME = Buffer.from('<!doctype html><html><body><div id="root"></div></body></html>')

test('发布标记落在 200 + text/html（站点首页回落）时按未标记处理', async () => {
  const store = publishedStore({ ARTIFACTS_WEBDAV: BASE }, async () => ({ status: 200, contentType: 'text/html; charset=utf-8', bytes: HOME }))
  assert.deepEqual(await store.read('v26.1123.1'), { platforms: [] })
})

test('发布标记 404 仍按未标记处理', async () => {
  const store = publishedStore({ ARTIFACTS_WEBDAV: BASE }, async () => ({ status: 404, contentType: 'text/html', bytes: Buffer.alloc(0) }))
  assert.deepEqual(await store.read('v26.1123.1'), { platforms: [] })
})

test('发布标记内容损坏仍是 JSON 类型时报错，不静默降级成空平台', async () => {
  const store = publishedStore({ ARTIFACTS_WEBDAV: BASE }, async () => ({ status: 200, contentType: 'application/octet-stream', bytes: Buffer.from('{ not json') }))
  await assert.rejects(store.read('v26.1123.1'), /不是有效 JSON/)
})

test('发布标记平台列表非法时照旧拒绝', async () => {
  const store = publishedStore({ ARTIFACTS_WEBDAV: BASE }, async () => ({ status: 200, contentType: 'application/json', bytes: Buffer.from('{"platforms":["windows"]}') }))
  await assert.rejects(store.read('v26.1123.1'), /平台列表无效/)
})

test('CI 候选落在 200 + text/html 时视为没有候选，不交给 JSON.parse', async () => {
  const read = async () => ({ contentType: 'text/html; charset=utf-8', bytes: HOME })
  assert.equal(await candidateReader({ ARTIFACTS_WEBDAV: BASE }, read)('v26.1123.1'), null)
})

test('CI 候选 404 时视为没有候选', async () => {
  const read = async () => { throw new Error('远端读取失败：HTTP 404') }
  assert.equal(await candidateReader({ ARTIFACTS_WEBDAV: BASE }, read)('v26.1123.1'), null)
})

test('CI 候选内容损坏时抛错，不把坏数据当成未发布', async () => {
  const read = async () => ({ contentType: 'application/octet-stream', bytes: Buffer.from('{ not json') })
  await assert.rejects(candidateReader({ ARTIFACTS_WEBDAV: BASE }, read)('v26.1123.1'))
})
