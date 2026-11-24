/**
 * [INPUT]: 真实专家表单、图片解码与主题样式，隔离的 Vite、Chromium 和内存资源仓库。
 * [OUTPUT]: 验证真实 PNG 选图、WebP 预览、保存回显、移除，以及浮雕主题的依赖检索间距。
 * [POS]: 专家表单的浏览器回归；覆盖宽窄布局，截图存临时目录。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
import assert from 'node:assert/strict'
import { createRequire } from 'node:module'
import { existsSync, mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { listenViteServer } from './helpers/vite-server.mjs'

const require = createRequire(import.meta.url)
const { chromium } = require('playwright')
const sharp = require('sharp')
const web = fileURLToPath(new URL('../', import.meta.url))
const output = mkdtempSync(join(tmpdir(), 'monkeyai-expert-avatar-'))
const entry = `
import React from 'react';
import { createRoot } from 'react-dom/client';
import { createBrowserHost } from '@monkeyai/host-bridge';
import '/src/app/styles.css';
import '/src/app/emboss.css';
import '/src/pages/settings/settings.css';
window.monkeyai = createBrowserHost();
const params = new URLSearchParams(location.search);
document.documentElement.classList.toggle('dark', params.has('dark'));
document.documentElement.dataset.settingsOpen = '';
const { initI18n } = await import('/src/shared/i18n/index.ts');
await initI18n('zh-CN');
const { useAuth } = await import('/src/entities/account/store.ts');
const { useSettings } = await import('/src/features/settings/store.ts');
const { ServerExpertDialog } = await import('/src/pages/settings/sections/ServerExpertDialog.tsx');
useAuth.setState({ account: { user: { id: 'preview-owner' }, server: { url: 'https://preview.invalid' } } });
let resource = null, revision = 0, avatar = null;
window.saved = [];
useSettings.setState({
  config: { models: { all: [] }, server: { experts: [], rules: [], skills: [], connectors: [] } },
  getResource: async () => ({ resource, etag: '"' + revision + '"' }),
  getResourceImage: async () => ({ dataUrl: avatar, path: resource.avatar_path }),
  saveResource: async (kind, input) => {
    window.saved.push(input);
    revision++;
    if ('avatar' in input) avatar = input.avatar;
    resource = { ...resource, ...input, id: 'preview-expert', avatar_path: avatar ? '/api/v1/experts/preview-expert/avatar?v=' + revision : undefined };
    return { resource, etag: '"' + revision + '"' };
  },
});
function Preview() {
  const [open, setOpen] = React.useState(true);
  return open ? React.createElement(ServerExpertDialog, { id: resource?.id ?? null, onClose: () => setOpen(false) })
    : React.createElement('button', { onClick: () => setOpen(true) }, '重新编辑专家');
}
createRoot(document.getElementById('root')).render(React.createElement(Preview));
`
const server = await listenViteServer({ root: web, configFile: join(web, 'vite.config.ts'), cacheDir: join(output, 'vite-cache'), logLevel: 'error', plugins: [{
  name: 'expert-avatar-preview',
  resolveId(id) { if (id === '/__expert-avatar.js') return '\0expert-avatar-entry' },
  load(id) { if (id === '\0expert-avatar-entry') return entry },
  configureServer(server) {
    server.middlewares.use(async (request, response, next) => {
      if (!request.url?.startsWith('/__expert-avatar.html')) return next()
      response.setHeader('Content-Type', 'text/html')
      response.end(await server.transformIndexHtml(request.url, '<!doctype html><html><head><meta name="viewport" content="width=device-width, initial-scale=1"></head><body><div id="root"></div><script type="module" src="/__expert-avatar.js"></script></body></html>'))
    })
  },
}] })

async function checkDependencySearch(page, theme) {
  await page.evaluate(theme => { document.documentElement.dataset.theme = theme }, theme)
  for (const tab of ['技能', '规则', '连接器']) {
    await page.getByRole('tab', { name: tab, exact: true }).click()
    const search = page.getByRole('search', { name: `在${tab}中查找` })
    const input = search.getByRole('searchbox')
    const iconGap = await input.evaluate(node => {
      const icon = node.closest('[role="search"]').querySelector('svg').getBoundingClientRect()
      const style = getComputedStyle(node)
      return node.getBoundingClientRect().left + parseFloat(style.borderLeftWidth) + parseFloat(style.paddingLeft) - icon.right
    })
    assert.ok(iconGap > 0, `${theme} ${tab}搜索图标与占位文字间距为 ${iconGap}px`)
    await input.fill('专家依赖检索'.repeat(12))
    await search.locator('[data-list-find-count]').waitFor()
    const countGap = await input.evaluate(node => {
      const count = node.closest('[role="search"]').querySelector('[data-list-find-count]').getBoundingClientRect()
      const style = getComputedStyle(node)
      return count.left - node.getBoundingClientRect().right + parseFloat(style.borderRightWidth) + parseFloat(style.paddingRight)
    })
    assert.ok(countGap > 0, `${theme} ${tab}搜索文字与计数间距为 ${countGap}px`)
    await input.fill('')
  }
  await page.getByRole('tab', { name: '技能', exact: true }).click()
  await page.evaluate(() => { delete document.documentElement.dataset.theme })
}

let browser
try {
  const executablePath = [process.env.CHROME_PATH, chromium.executablePath(), '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome'].find(path => path && existsSync(path))
  assert.ok(executablePath, '没有可用的本机 Chromium')
  browser = await chromium.launch({ executablePath, headless: true })
  const png = await sharp({ create: { width: 800, height: 400, channels: 4, background: '#a56bd4' } }).png().toBuffer()
  for (const { width, dark } of [{ width: 1100, dark: false }, { width: 390, dark: true }]) {
    const page = await browser.newPage({ viewport: { width, height: 800 } })
    const errors = []
    page.on('pageerror', error => errors.push(error.message))
    await page.goto(`http://127.0.0.1:${server.port}/__expert-avatar.html${dark ? '?dark' : ''}`)
    await page.getByRole('button', { name: '上传头像', exact: true }).waitFor()
    await checkDependencySearch(page, dark ? 'textured-gray' : 'century-blue')
    await page.locator('#server-expert-name').fill('写作专家')
    await page.locator('#server-expert-prompt').fill('梳理结构，精简表达，保留原意。')
    await page.locator('input[type="file"]').setInputFiles({ name: 'avatar.png', mimeType: 'image/png', buffer: png })
    await page.getByRole('button', { name: '更换头像', exact: true }).waitFor()
    const image = page.locator('[role="dialog"] img')
    await image.evaluate(img => img.decode())
    const result = await image.evaluate(img => ({ width: img.naturalWidth, height: img.naturalHeight, src: img.src }))
    assert.equal(result.width, 256)
    assert.equal(result.height, 128)
    assert.match(result.src, /^data:image\/webp;base64,/)
    const dialog = page.getByRole('dialog')
    assert.ok(await dialog.evaluate(node => node.scrollWidth <= node.clientWidth + 1), '头像字段不造成横向溢出')
    await page.screenshot({ path: join(output, `avatar-${width}.png`), fullPage: true })
    await page.locator('button[type="submit"]').click()
    await page.getByRole('button', { name: '重新编辑专家' }).click()
    await page.waitForFunction(() => document.querySelector('[role="dialog"] img')?.src.startsWith('data:image/webp;'))
    assert.equal(await image.getAttribute('src'), result.src)
    await page.getByRole('button', { name: '移除头像', exact: true }).click()
    assert.equal(await image.count(), 0)
    await page.locator('button[type="submit"]').click()
    const saves = await page.evaluate(() => window.saved)
    assert.equal(saves.length, 2)
    assert.equal(saves[0].avatar, result.src)
    assert.equal(saves[1].avatar, null)
    assert.deepEqual(errors, [])
    await page.close()
  }
  process.stdout.write(`依赖检索间距、头像选图、保存回显、移除和两种布局通过。截图：${output}\n`)
} finally {
  await browser?.close()
  await server.close()
}
