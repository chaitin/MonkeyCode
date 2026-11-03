/**
 * [INPUT]: 真实资源客户端、目录适配、MCP 界面边界、选择器、基础与主题 CSS、Playwright。
 * [OUTPUT]: 验证两类弹层在覆盖式与占位式滚动条下右缘对齐、滚动及内容留白，四主题搜索框聚焦前后不重复绘制、云端空字段补齐、缩略图及选中预览；图片设计的真实选择与发送携带两项标签，清空不回填历史；可选实测公开或云端目录。
 * [POS]: node apps/web/test/design-resource-picker.browser.mjs；默认离线，MONKEYAI_RESOURCE_LIVE=1 使用公开目录；MONKEYAI_RESOURCE_CLOUD_TOKEN_URL 仅从本机取得内存凭据做云端只读验收，不记录凭据。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
import assert from 'node:assert/strict'
import { existsSync } from 'node:fs'
import { mkdtemp } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { createRequire } from 'node:module'
import { createServer } from 'vite'
import { createResourceClient } from '../../design-provider/src/catalog/resource-client.ts'
import { storedZip } from '../../design-provider/test/resource-fixtures.ts'
import { designCatalogSource, loadDesignCatalog } from '../../design-provider/src/catalog/catalog.ts'

const require = createRequire(import.meta.url)
const { chromium } = require('playwright')
const root = fileURLToPath(new URL('../', import.meta.url))
const output = await mkdtemp(resolve(tmpdir(), 'monkeyai-resource-picker-'))
const credentialUrl = process.env.MONKEYAI_RESOURCE_CLOUD_TOKEN_URL
if (credentialUrl) assert.equal(new URL(credentialUrl).hostname, '127.0.0.1', '云端实测凭据只能从本机临时诊断取得')
const cloudCredential = credentialUrl ? await (await fetch(credentialUrl)).json() : null
const live = process.env.MONKEYAI_RESOURCE_LIVE === '1' || Boolean(cloudCredential)
const source = cloudCredential ? 'respub' : live ? 'ohmyinspire' : 'respub'
const response = data => Response.json({ code: 0, data })
const systems = ['airbnb', 'apple'].map(id => ({ id, name: id === 'airbnb' ? 'Airbnb' : 'Apple', content_digest: 'sha256:' + 'b'.repeat(64) }))
const contexts = ['deck', 'document', 'image', 'prototype', 'video']
const styles = contexts.map(context => ({ id: context + '-swiss-minimal', title: 'Swiss minimal', context, description: 'Precise grid and whitespace', content_digest: 'sha256:' + 'c'.repeat(64), preview: { type: 'image', url: 'https://hub.example.test/api/design/catalog/previews/' + context + '/current' } }))
const client = createResourceClient({
  config: async () => { throw new Error('unexpected server config') },
  token: async () => cloudCredential ?? ({ token: 'browser-test-only', expires_at: '2030-01-01T00:00:00Z' }),
  monkeyAI: async () => { throw new Error('unexpected server transport') },
  remote: live ? fetch : async url => {
    const parsed = new URL(url)
    if (parsed.pathname.endsWith('/snapshot')) return response({ publisher_id: 'pub-1', revision: 'a'.repeat(64), schema_version: 1, digest_schema: 'design-content-v1' })
    const detail = systems.find(item => parsed.pathname.endsWith('/' + item.id))
    if (detail) return response({ ...detail, category: '', colors: null, metadata: { file_roles: { ['design-system-' + detail.id + '/metadata.json']: 'source' } }, download_url: 'https://hub.example.test/api/design/packages/' + detail.id + '.zip' })
    if (parsed.pathname.includes('/packages/')) {
      const id = parsed.pathname.split('/').at(-1).replace('.zip', '')
      return new Response(new Uint8Array(storedZip({ ['design-system-' + id + '/metadata.json']: JSON.stringify({ category: 'E-Commerce & Retail', colors: ['#ffffff', '#222222', '#ff385c'] }) })), { headers: { 'content-type': 'application/zip' } })
    }
    const page = Number(parsed.searchParams.get('page') ?? 1)
    if (parsed.pathname.endsWith('/design-systems')) return response({ items: systems.slice(page - 1, page) })
    if (parsed.pathname.endsWith('/styles')) return response({ items: page === 1 ? styles.filter(item => item.context === parsed.searchParams.get('context')) : [] })
    throw new Error('unexpected catalog request: ' + parsed.pathname)
  },
}, live ? {} : { respubBaseUrl: 'https://hub.example.test/api/design' })
const catalog = designCatalogSource(client, source)
const entry = `
import React from 'react';
import { createRoot } from 'react-dom/client';
import { createBrowserHost } from '@monkeyai/host-bridge';
import { installPreviewRuntime, installPreviewCapability, PREVIEW_ENDPOINT } from '/test/helpers/preview-runtime.ts';
import '/src/app/styles.css';
import '/src/app/emboss.css';
import '/src/shared/theme/background.css';
installPreviewRuntime(() => ({}));
window.monkeyai = { ...createBrowserHost(), kind: 'electron', platform: 'darwin', getRuntimeEndpoint: async () => PREVIEW_ENDPOINT };
installPreviewCapability('monkeyai-design', async (name, args) => {
  const response = await fetch('/__resource-call', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ name, args }) });
  if (!response.ok) throw new Error(await response.text());
  return response.json();
});
const params = new URLSearchParams(location.search);
document.documentElement.dataset.theme = params.get('theme');
document.documentElement.classList.toggle('dark', ['dark', 'textured-gray'].includes(params.get('theme')));
const { initI18n } = await import('/src/shared/i18n/index.ts');
await initI18n('zh-CN');
const { DesignResourcePicker } = await import('/src/features/sessions/DesignResourcePicker.tsx');
function Preview() {
  const [selected, setSelected] = React.useState(null);
  return React.createElement('main', { style: { position: 'fixed', bottom: 36, left: 16, right: 16 } },
    React.createElement(DesignResourcePicker, { resource: params.get('resource'), selected, compact: true, onSelect: setSelected }));
}
createRoot(document.getElementById('root')).render(React.createElement(Preview));
`
const server = await createServer({ root, cacheDir: resolve(output, 'vite-cache'), configFile: resolve(root, 'vite.config.ts'), server: { host: '127.0.0.1', port: 0, strictPort: false }, plugins: [{
  name: 'design-resource-browser-fixture',
  resolveId(id) { if (id === '/__resource-entry.js') return '\0resource-picker-entry' },
  load(id) { if (id === '\0resource-picker-entry') return entry },
  configureServer(server) {
    server.middlewares.use(async (request, res, next) => {
      try {
        if (request.url?.startsWith('/__resource-picker.html')) {
          res.setHeader('Content-Type', 'text/html')
          res.end(await server.transformIndexHtml(request.url, '<!doctype html><html><head><meta name="viewport" content="width=device-width, initial-scale=1"></head><body><div id="root"></div><script type="module" src="/__resource-entry.js"></script></body></html>'))
        } else if (request.url === '/__resource-call') {
          let body = ''
          for await (const chunk of request) body += chunk
          const { name, args } = JSON.parse(body)
          let result
          if (name === 'design_catalog') result = await loadDesignCatalog(catalog, [], args)
          else if (name === 'design_resource_media') result = live ? await client.mediaUrl(args.url) : { url: args.url, expiresAt: '2030-01-01T00:00:00Z' }
          else throw new Error('unexpected tool: ' + name)
          res.setHeader('Content-Type', 'application/json')
          res.end(JSON.stringify(result))
        } else next()
      } catch (error) { res.statusCode = 500; res.end(String(error)) }
    })
  },
}] })
await server.listen()
const executable = [process.env.CHROME_PATH, chromium.executablePath(), '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome'].find(path => path && existsSync(path))
let browser
async function checkScrollEdge(page, resource) {
  const list = page.locator('.design-resource-list')
  await list.evaluate(el => { el.style.maxHeight = '48px' })
  for (const scrollbarWidth of [0, 12]) {
    const style = await page.addStyleTag({ content: '.design-resource-list { scrollbar-width: auto; scrollbar-color: auto; } .design-resource-list::-webkit-scrollbar { width: ' + scrollbarWidth + 'px; }' })
    await list.evaluate(el => { el.scrollTop = 0 })
    const geometry = await list.evaluate(el => {
      const panel = el.closest('.design-resource-panel')
      const search = panel.querySelector('.capability-search')
      const card = el.querySelector('.design-resource-item')
      const rect = el.getBoundingClientRect()
      return {
        rightGap: panel.getBoundingClientRect().right - rect.right,
        border: parseFloat(getComputedStyle(panel).borderRightWidth),
        leftGap: card.getBoundingClientRect().left - search.getBoundingClientRect().left,
        padding: parseFloat(getComputedStyle(el).paddingRight),
        gutter: el.offsetWidth - el.clientWidth,
        overflowX: el.scrollWidth - el.clientWidth,
        overflowY: el.scrollHeight - el.clientHeight,
      }
    })
    assert.ok(Math.abs(geometry.rightGap - geometry.border) < 1, resource + '：滚动区域右缘必须贴到弹窗内边缘')
    assert.ok(Math.abs(geometry.leftGap) < 1, '卡片仍与搜索框左侧对齐')
    assert.equal(geometry.padding, 12, '滚动区域内部保留卡片右侧留白')
    assert.equal(geometry.gutter, scrollbarWidth, '确认分别覆盖不占位和占位式滚动条')
    assert.ok(geometry.overflowX <= 1, '不能引入横向溢出')
    assert.ok(geometry.overflowY > 0, '必须用实际溢出内容验收滚动')
    const searchBefore = await page.locator('.design-resource-panel .capability-search').boundingBox()
    const box = await list.boundingBox()
    await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2)
    await page.mouse.wheel(0, 160)
    await page.waitForFunction(() => document.querySelector('.design-resource-list').scrollTop > 0)
    assert.deepEqual(await page.locator('.design-resource-panel .capability-search').boundingBox(), searchBefore, '滚动列表不能带走搜索框')
    await style.evaluate(el => el.remove())
  }
  await list.evaluate(el => { el.style.removeProperty('max-height'); el.scrollTop = 0 })
}
try {
  assert.ok(executable, '未找到 Chromium，可设置 CHROME_PATH')
  browser = await chromium.launch({ executablePath: executable, headless: true, ignoreDefaultArgs: ['--hide-scrollbars'] })
  const failures = []
  for (const theme of ['light', 'dark', 'century-blue', 'textured-gray']) for (const width of [1006, 390]) for (const resource of ['design-system', 'style']) {
    const page = await browser.newPage({ viewport: { width, height: 700 } })
    page.on('pageerror', error => failures.push(error.message))
    if (!live) await page.route('https://hub.example.test/**', route => route.fulfill({ contentType: 'image/svg+xml', body: '<svg xmlns="http://www.w3.org/2000/svg" width="320" height="180"><rect width="320" height="180" fill="#e5ded4"/><rect x="20" y="20" width="80" height="80" fill="#c33"/></svg>' }))
    await page.goto(server.resolvedUrls.local[0] + '__resource-picker.html?theme=' + theme + '&resource=' + resource)
    await page.locator('.design-resource-trigger').click()
    const cards = page.locator('.design-resource-item')
    await cards.first().waitFor({ timeout: 120_000 })
    const search = page.locator('.design-resource-panel .capability-search')
    const input = search.locator('input')
    const namedTheme = theme === 'century-blue' || theme === 'textured-gray'
    if (namedTheme) {
      assert.ok(await page.evaluate(() => getComputedStyle(document.documentElement).getPropertyValue('--emboss-well').trim()), '验收必须加载实际主题样式')
    }
    assert.equal((await search.boundingBox()).height, 28, '搜索框高度保持紧凑')
    assert.equal(await search.evaluate(el => getComputedStyle(el).borderRadius), '8px')
    for (const focused of [false, true]) {
      if (focused) await input.focus()
      await input.evaluate(el => Promise.all(el.getAnimations().map(animation => animation.finished.catch(() => {}))))
      const inner = await input.evaluate(el => {
        const css = getComputedStyle(el)
        return { background: css.backgroundColor, shadow: css.boxShadow, border: css.borderTopWidth, radius: css.borderRadius, padding: css.paddingInline }
      })
      assert.deepEqual(inner, { background: 'rgba(0, 0, 0, 0)', shadow: 'none', border: '0px', radius: '0px', padding: '0px' }, `${theme} ${resource}：${focused ? '聚焦' : '未聚焦'}时内层输入不能叠加底色、阴影、边框或内边距`)
      assert.equal(await search.evaluate(el => getComputedStyle(el).boxShadow), 'none', '菜单搜索外壳不叠凹槽阴影')
      if (namedTheme && focused) assert.equal(await search.evaluate(el => getComputedStyle(el).outlineWidth), '2px', '键盘焦点绘制在外壳')
    }
    await input.fill('__no_matching_resource__')
    assert.equal(await cards.count(), 0, '输入搜索词后筛选资源')
    await input.fill('')
    await cards.first().waitFor()
    await input.blur()
    if (theme === 'light' && width === 1006) console.log(resource + ': ' + await cards.count())
    if (resource === 'design-system') {
      assert.ok(await cards.count() >= 2, '短分页仍应读到完整目录')
      const incomplete = await cards.evaluateAll(items => items.filter(item => !item.querySelector('small')?.textContent?.trim() || !item.querySelector('.design-resource-palette i')).length)
      assert.equal(incomplete, 0, '每张卡片都应显示分类和色块')
      const color = cards.first().locator('.design-resource-palette i').first()
      const box = await color.boundingBox()
      assert.ok(box.width >= 10 && box.height >= 8, '色块必须有实际绘制尺寸')
      if (!live) assert.equal(await color.evaluate(item => getComputedStyle(item).backgroundColor), 'rgb(255, 255, 255)')
    } else {
      assert.ok(await cards.count() >= contexts.length, '应显示全部风格类型')
      await page.waitForFunction(() => Array.from(document.querySelectorAll('.design-resource-item')).every(card => { const image = card.querySelector('img'); return image?.complete && image.naturalWidth > 0 }), null, { timeout: 120_000 })
      const box = await cards.first().locator('img').boundingBox()
      assert.ok(box.width > 50 && box.height > 50, '缩略图必须有实际绘制尺寸')
    }
    const panel = await page.locator('.design-resource-panel').boundingBox()
    assert.ok(panel.x >= 0 && panel.x + panel.width <= width, '窄屏面板不能越出视口')
    await checkScrollEdge(page, resource)
    await page.screenshot({ path: resolve(output, resource + '-' + theme + '-' + width + '.png') })
    await cards.first().click()
    await page.locator(resource === 'design-system' ? '.design-resource-selected-colors i' : '.design-resource-selected-preview').first().waitFor()
    await page.locator('.design-resource-trigger').click()
    await cards.first().waitFor()
    await page.locator('.design-resource-clear').waitFor()
    await checkScrollEdge(page, resource)
    await page.close()
  }
  for (const theme of ['light', 'dark']) for (const width of [1006, 390]) {
    const page = await browser.newPage({ viewport: { width, height: 800 }, reducedMotion: 'reduce' })
    page.on('pageerror', error => failures.push(error.message))
    if (!live) await page.route('https://hub.example.test/**', route => route.fulfill({ contentType: 'image/svg+xml', body: '<svg xmlns="http://www.w3.org/2000/svg" width="320" height="180"><rect width="320" height="180" fill="#222"/></svg>' }))
    await page.goto(new URL('/test/session-controls-preview.html?scene=design-session&' + (theme === 'dark' ? 'dark&' : '') + (width === 390 ? 'lang=en' : ''), server.resolvedUrls.local[0]).href)
    await page.locator('textarea.composer-input').waitFor()
    await page.evaluate(async () => {
      const { useSessions } = await import('/src/features/sessions/store.ts')
      const id = 'preview-session'
      const update = changes => useSessions.setState(state => ({ views: { ...state.views, [id]: { ...state.views[id], ...changes } } }))
      update({ status: 'idle', queue: { paused: false, messages: [] } })
      window.__designTagTexts = []
      useSessions.setState({
        designCatalog: async args => (await fetch('/__resource-call', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ name: 'design_catalog', args }) })).json(),
        designStyleDecision: async (_id, _decision, ref) => update({ design: { ...useSessions.getState().views[id].design, styleRef: ref ?? null } }),
        designSystemSet: async (_id, ref) => update({ design: { ...useSessions.getState().views[id].design, designSystemRef: ref ?? null } }),
        send: async (_id, text) => {
          window.__designTagTexts.push(text)
          const message = JSON.parse(JSON.stringify({ id: 'resource-message-' + window.__designTagTexts.length, role: 'user', at: Date.now(), parts: [{ type: 'text', text }] }))
          update({ messages: [...useSessions.getState().views[id].messages, message] })
        },
      })
    })
    for (const resource of ['style', 'design-system']) {
      await page.locator('.design-resource-trigger').nth(resource === 'style' ? 0 : 1).click()
      await page.locator('.design-resource-panel[data-resource="' + resource + '"] .design-resource-item').first().click()
      await page.waitForFunction(field => Boolean(JSON.parse(localStorage.getItem('design-preferences:preview-account:preview-session') ?? '{}')[field]), resource === 'style' ? 'style' : 'designSystem')
    }
    const selected = await page.evaluate(() => {
      const saved = JSON.parse(localStorage.getItem('design-preferences:preview-account:preview-session'))
      return { style: saved.style.name, system: saved.designSystem.name }
    })
    const send = async (index, text) => {
      await page.locator('textarea.composer-input').fill(text)
      await page.locator('.composer-send').click()
      const message = page.locator('[data-message-id="resource-message-' + index + '"]')
      await message.waitFor()
      assert.equal(await message.locator('.bg-primary').innerText(), text, '气泡正文不混入偏好说明')
      return message
    }
    const first = await send(1, '验证当前选择')
    const tags = first.locator('.message-context-chip')
    assert.equal(await tags.count(), 2, '图片设计必须分别携带风格和系统标签')
    const titles = await tags.evaluateAll(items => items.map(item => item.title))
    assert.ok(titles[0].includes(selected.style))
    assert.ok(titles[1].includes(selected.system))
    assert.equal(await tags.evaluateAll(items => items.every(item => Boolean(item.compareDocumentPosition(item.closest('.chat-message').querySelector('.bg-primary')) & Node.DOCUMENT_POSITION_FOLLOWING))), true, '两项标签必须位于气泡上方')
    await page.screenshot({ path: resolve(output, 'message-tags-' + theme + '-' + width + '.png') })
    await page.locator('.design-resource-trigger').nth(0).click()
    await page.locator('.design-resource-clear').click()
    const second = await send(2, '只保留设计系统')
    assert.equal(await second.locator('.message-context-chip').count(), 1)
    assert.ok((await second.locator('.message-context-chip').getAttribute('title')).includes(selected.system))
    await page.locator('.design-resource-trigger').nth(1).click()
    await page.locator('.design-resource-clear').click()
    const third = await send(3, '清空两项选择')
    assert.equal(await third.locator('.message-context-chip').count(), 0)
    assert.deepEqual(await tags.evaluateAll(items => items.map(item => item.title)), titles, '当前选择清空不改写历史标签')
    const texts = await page.evaluate(() => window.__designTagTexts)
    assert.ok(texts[0].includes(selected.style) && texts[0].includes(selected.system), '发送内容本身携带选择，不是气泡临时补画')
    assert.ok(!texts[1].includes(selected.style) && texts[1].includes(selected.system))
    assert.equal(texts[2], '清空两项选择')
    assert.equal(await page.locator('[data-message-id="user"] .message-context-chip').count(), 0, '原本没有偏好的历史消息不回填当前选择')
    await page.close()
  }
  assert.deepEqual(failures, [])
  console.log('资源展示浏览器验收通过：' + source + '，四主题资源选择与搜索、明暗主题发送 × 1006/390px，分类、色块、缩略图、选中预览和图片设计发送标签/清空/历史隔离；截图 ' + output)
} finally {
  await browser?.close()
  await server.close()
}
