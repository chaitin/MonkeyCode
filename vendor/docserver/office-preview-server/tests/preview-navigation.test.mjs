import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import { chromium } from 'playwright';

const html = readFileSync(new URL('../static/preview.html', import.meta.url), 'utf8');
const script = readFileSync(new URL('../static/preview.js', import.meta.url), 'utf8');

// PDF parsing is outside this regression: run the real preview layout and handlers with 15 landscape pages.
const pdfFixture = `
  const pdfjsLib = {
    GlobalWorkerOptions: {},
    getDocument: () => ({ promise: Promise.resolve({
      numPages: 15,
      getPage: async () => ({
        getViewport: ({ scale }) => ({ width: 960 * scale, height: 540 * scale }),
        render: () => ({ promise: Promise.resolve() }),
        streamTextContent: () => ({}),
      }),
    }) }),
    TextLayer: class { render() { return Promise.resolve(); } },
  };
  class EventSource {
    constructor() { window.previewEvents = this; this.handlers = {}; }
    addEventListener(name, callback) { this.handlers[name] = callback; }
    close() {}
    emit(name, data) { this.handlers[name]?.({ data: JSON.stringify(data) }); }
  }
`;

// PLAYWRIGHT_CHANNEL=chrome can use a locally installed Chrome instead of Playwright's bundled Chromium.
test('PPT page navigation scrolls only the page pane and leaves the toolbar fully visible', async t => {
  const browser = await chromium.launch({ headless: true, ...(process.env.PLAYWRIGHT_CHANNEL ? { channel: process.env.PLAYWRIGHT_CHANNEL } : {}) });
  t.after(() => browser.close());
  const page = await browser.newPage({ viewport: { width: 1047, height: 700 } });
  await page.setContent(html.replace(/<script\b[^>]*>[\s\S]*?<\/script>/g, ''));
  await page.addScriptTag({ content: pdfFixture + script.replace(/^import .*;\n/, '') });
  await page.evaluate(() => renderPdf('fixture'));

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
});

test('missing-font notice survives rendering and does not interpret diagnostics as HTML', async t => {
  const browser = await chromium.launch({ headless: true, ...(process.env.PLAYWRIGHT_CHANNEL ? { channel: process.env.PLAYWRIGHT_CHANNEL } : {}) });
  t.after(() => browser.close());
  const page = await browser.newPage({ viewport: { width: 1047, height: 700 } });
  await page.setContent(html.replace(/<script\b[^>]*>[\s\S]*?<\/script>/g, ''));
  await page.addScriptTag({ content: pdfFixture + script.replace(/^import .*;\n/, '') });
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
