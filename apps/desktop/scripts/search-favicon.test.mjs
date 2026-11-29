import assert from 'node:assert/strict'
import { test } from 'node:test'
import { publicIconURL, resolveSearchIcons } from '../src/main/browser/search-favicon.ts'

test('优先使用提供的图标，复用已加载的快照，同批相同地址只取一次', async () => {
  const supplied = 'https://github.githubassets.com/favicons/favicon.svg'
  const hits = [{ url: 'https://github.com/', faviconUrl: supplied }, { url: 'https://github.com/search', faviconUrl: supplied }, { url: 'https://www.rareui.com/', favicon: 'saved' }]
  const requests = []
  await resolveSearchIcons(hits, new AbortController().signal, async url => { requests.push(url.href); return 'provided' })
  assert.deepEqual(requests, [supplied]); assert.deepEqual(hits.map(h => h.favicon), ['provided', 'provided', 'saved'])
})

test('坏地址和无法解码的图片回退到根目录；不为搜索引擎中转链接冒充站点图标', async () => {
  const supplied = 'https://github.githubassets.com/favicons/favicon.svg'
  const hits = [{ url: 'https://github.com/search', faviconUrl: supplied }, { url: 'https://www.baidu.com/s', faviconUrl: 'file:///favicon.ico' }, { url: 'https://www.bing.com/ck/a' }]
  const requests = []
  await resolveSearchIcons(hits, new AbortController().signal, async url => { requests.push(url.href); return url.pathname === '/favicon.ico' ? 'root' : undefined })
  assert.deepEqual(requests.sort(), [supplied, 'https://github.com/favicon.ico', 'https://www.baidu.com/favicon.ico'].sort())
  assert.deepEqual(hits.map(h => h.favicon), ['root', 'root', undefined])
})

test('本机地址、认证信息和非默认端口不发请求；取消后不再尝试备用图标', async () => {
  for (const raw of ['https://localhost/', 'http://127.0.0.1/', 'http://[::1]/', 'file:///a', 'https://a.test:90/', 'https://u:p@a.test/', 'http://router.local/']) assert.equal(publicIconURL(raw), undefined)
  const controller = new AbortController(), requests = []
  const hits = [{ url: 'https://github.com/', faviconUrl: 'https://github.githubassets.com/favicons/favicon.svg' }]
  await resolveSearchIcons(hits, controller.signal, async url => { requests.push(url.href); controller.abort(); return undefined })
  assert.deepEqual(requests, [hits[0].faviconUrl]); assert.equal(hits[0].favicon, undefined)
})

test('提供的图标未响应时仍给根图标留出等待时间', async () => {
  const hits = [{ url: 'https://github.com/', faviconUrl: 'https://github.githubassets.com/favicons/favicon.svg' }]
  await resolveSearchIcons(hits, new AbortController().signal, async url => url.pathname === '/favicon.ico' ? 'root' : new Promise(() => {}))
  assert.equal(hits[0].favicon, 'root')
})
