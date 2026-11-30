/**
 * [INPUT]: 使用实际预览页面、随包词表、15 页样稿和可控的进度事件。
 * [OUTPUT]: 验证翻页、字体提醒、十语切换与加载失败时的焦点和阅读位置。
 * [POS]: Office 预览外壳的浏览器回归；Rust 用例单独验证文件转换。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import { chromium } from 'playwright';

const staticFile = name => readFileSync(new URL('../static/' + name, import.meta.url), 'utf8');
const { previewMessages } = await import('data:text/javascript;charset=utf-8,' + encodeURIComponent(staticFile('preview-locale.js')));

const pdfFixture = `
  export const GlobalWorkerOptions = {};
  export const getDocument = () => ({ promise: Promise.resolve({
    numPages: 15,
    getPage: async () => ({
      getViewport: ({ scale }) => ({ width: 960 * scale, height: 540 * scale }),
      render: () => ({ promise: Promise.resolve() }),
      streamTextContent: () => ({}),
    }),
  }) });
  export class TextLayer { render() { return Promise.resolve(); } }
`;

async function openPreview(page, tag = 'zh-CN') {
  const files = {
    '/p/fixture123': ['text/html', staticFile('preview.html')],
    '/preview.js': ['application/javascript', staticFile('preview.js')],
    '/preview-locale.js': ['application/javascript', staticFile('preview-locale.js')],
    '/vendor/pdf.js': ['application/javascript', pdfFixture],
  };
  await page.route('http://preview.test/**', async route => {
    const [contentType, body] = files[new URL(route.request().url()).pathname];
    await route.fulfill({ contentType, body });
  });
  await page.addInitScript(() => {
    window.EventSource = class {
      constructor() { window.previewEvents = this; this.handlers = {}; }
      addEventListener(name, callback) { this.handlers[name] = callback; }
      close() {}
      emit(name, data) { this.handlers[name]?.({ data: JSON.stringify(data) }); }
    };
  });
  await page.goto('http://preview.test/p/fixture123?t=t#' + tag);
}

// PLAYWRIGHT_CHANNEL=chrome can use a locally installed Chrome instead of Playwright's bundled Chromium.
test('PPT page navigation scrolls only the page pane and leaves the toolbar fully visible', async t => {
  const browser = await chromium.launch({ headless: true, ...(process.env.PLAYWRIGHT_CHANNEL ? { channel: process.env.PLAYWRIGHT_CHANNEL } : {}) });
  t.after(() => browser.close());
  const page = await browser.newPage({ viewport: { width: 1047, height: 700 } });
  await openPreview(page);
  await page.evaluate(() => previewEvents.emit('ready', { mime: 'application/pdf', docUrl: 'fixture' }));
  await page.waitForFunction(() => document.getElementById('status').style.display === 'none');

  // A small outer overflow must never be consumed by page navigation, even with overflow:hidden ancestors.
  await page.evaluate(() => { document.body.style.paddingBottom = '20px'; });
  const toolbarTop = await page.locator('#toolbar').evaluate(element => element.getBoundingClientRect().top);

  async function assertPage(index) {
    await page.waitForFunction(index => {
      const pane = document.getElementById('pdf-pages');
      const target = pane.children[index];
      return Math.abs(target.getBoundingClientRect().top - pane.getBoundingClientRect().top) < 1
        && document.getElementById('page-label').textContent === `${index + 1} / 15`;
    }, index);
    const state = await page.evaluate(() => ({
      toolbarTop: document.getElementById('toolbar').getBoundingClientRect().top,
      rootScroll: document.scrollingElement.scrollTop,
      bodyScroll: document.body.scrollTop,
      paneScroll: document.getElementById('pdf-pages').scrollTop,
      toolbarHeight: document.getElementById('toolbar').getBoundingClientRect().height,
    }));
    assert.equal(state.toolbarTop, toolbarTop, 'page navigation must not move or crop the toolbar');
    assert.equal(state.rootScroll, 0);
    assert.equal(state.bodyScroll, 0);
    assert.ok(state.paneScroll > 0, 'the selected slide must actually be brought into view');
    assert.ok(state.toolbarHeight >= 48);
  }

  await page.locator('.pdf-thumb').nth(7).click();
  await assertPage(7);
  await page.locator('#page-next').click();
  await assertPage(8);
  await page.locator('#page-prev').click();
  await assertPage(7);
  await page.evaluate(() => document.activeElement.blur());
  await page.keyboard.press('PageDown');
  await assertPage(8);
  await page.keyboard.press('PageUp');
  await assertPage(7);
  await page.locator('.pdf-thumb').last().click();
  await assertPage(14);
});

test('missing-font notice survives rendering and does not interpret diagnostics as HTML', async t => {
  const browser = await chromium.launch({ headless: true, ...(process.env.PLAYWRIGHT_CHANNEL ? { channel: process.env.PLAYWRIGHT_CHANNEL } : {}) });
  t.after(() => browser.close());
  const page = await browser.newPage({ viewport: { width: 1047, height: 700 } });
  await openPreview(page);
  await page.evaluate(() => previewEvents.emit('ready', {
    mime: 'application/pdf', docUrl: 'fixture',
    fontWarnings: ['requested font family "<img src=x onerror=alert(1)>" unavailable'],
  }));
  await page.waitForFunction(() => document.getElementById('status').style.display === 'none');
  assert.equal(await page.locator('#font-warning').isVisible(), true);
  assert.match(await page.locator('#font-warning').textContent(), /替代字体/);
  assert.equal(await page.locator('#font-warning img').count(), 0);
  assert.equal(await page.locator('#toolbar').isVisible(), true);
  await page.evaluate(() => previewEvents.emit('ready', { mime: 'application/pdf', docUrl: 'fixture' }));
  assert.equal(await page.locator('#font-warning').isVisible(), false);
});

test('all desktop locales preserve the preview session, zoom, focus and current page', async t => {
  const browser = await chromium.launch({ headless: true, ...(process.env.PLAYWRIGHT_CHANNEL ? { channel: process.env.PLAYWRIGHT_CHANNEL } : {}) });
  t.after(() => browser.close());
  const page = await browser.newPage({ viewport: { width: 390, height: 650 } });
  page.setDefaultTimeout(6000);
  const requests = [];
  page.on('request', req => requests.push(req.url()));
  await openPreview(page, 'ja-JP');
  assert.equal(await page.title(), 'ドキュメントのプレビュー');
  await page.evaluate(() => previewEvents.emit('progress', { phase: 'parsing', total: 4096, percent: 43, stage: 'fonts' }));
  const change = tag => page.evaluate(tag => window.dispatchEvent(new CustomEvent('monkeyai:preview-locale', { detail: tag })), tag);
  await change('ar');
  assert.match(await page.locator('#status-text').innerText(), /تجهيز الخطوط/);
  await page.evaluate(() => previewEvents.emit('ready', { mime: 'application/pdf', docUrl: 'fixture' }));
  await page.waitForFunction(() => document.getElementById('status').style.display === 'none');
  await page.locator('#zoom-in').click();
  await page.locator('#page-next').click();
  await page.waitForFunction(() => document.querySelectorAll('.pdf-thumb')[1].hasAttribute('aria-current') &&
    Math.abs(document.querySelectorAll('.pdf-page')[1].getBoundingClientRect().top - document.querySelector('#pdf-pages').getBoundingClientRect().top) < 1).catch(async err => {
    const state = await page.evaluate(() => ({
      page: document.getElementById('page-label').textContent, top: document.getElementById('pdf-pages').scrollTop,
      pane: document.getElementById('pdf-pages').getBoundingClientRect().top,
      pages: [...document.querySelectorAll('.pdf-page')].slice(0, 5).map(el => [el.getBoundingClientRect().top, el.clientHeight]),
    }));
    throw new Error(JSON.stringify(state), { cause: err });
  });
  const scroll = await page.locator('#pdf-pages').evaluate(el => el.scrollTop);
  const count = requests.length;
  for (const [tag, copy] of Object.entries(previewMessages)) {
    await change(tag);
    assert.equal(await page.title(), copy.title);
    assert.equal(await page.locator('html').getAttribute('dir'), tag === 'ar' ? 'rtl' : 'ltr');
    assert.equal(await page.locator('#page-next').getAttribute('aria-label'), copy.next);
    assert.equal(await page.locator('#delivery-note').innerText(), copy.readOnly);
    assert.equal(await page.locator('#delivery-note').isVisible(), true);
    assert.equal(await page.locator('.pdf-thumb').nth(1).getAttribute('aria-label'), copy.page.replace('{n}', new Intl.NumberFormat(tag).format(2)));
    assert.equal(await page.locator('#zoom-label').innerText(), new Intl.NumberFormat(tag, { style: 'percent' }).format(1.25));
    assert.equal(await page.locator('#pdf-pages').evaluate(el => el.scrollTop), scroll);
    assert.equal(await page.evaluate(() => document.activeElement.id), 'page-next');
    for (const btn of await page.locator('#toolbar button').all()) {
      const box = await btn.boundingBox();
      assert.ok(box && box.x >= 0 && box.x + box.width <= 390.5, tag + ' ' + await btn.textContent());
    }
  }
  assert.equal(requests.length, count);
  await page.evaluate(() => document.activeElement.blur());
  await page.keyboard.press('ArrowLeft');
  await page.waitForFunction(() => document.querySelectorAll('.pdf-thumb')[2].hasAttribute('aria-current'));
  await page.keyboard.press('ArrowRight');
  await page.waitForFunction(() => document.querySelectorAll('.pdf-thumb')[1].hasAttribute('aria-current'));
  await page.evaluate(() => previewEvents.emit('error', { code: 'convert_failed', message: 'bad <xlsx>' }));
  await change('fr-FR');
  assert.match(await page.locator('#status-text').innerText(), /fichier d’origine/);
  assert.equal(await page.locator('#diagnostic').textContent(), 'bad <xlsx>');
  await page.getByRole('button', { name: 'Recharger l’aperçu' }).click();
  await page.waitForFunction(() => document.documentElement.lang === 'fr-FR');
  assert.equal(await page.title(), 'Aperçu du document');
});
