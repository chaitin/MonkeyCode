import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, before, test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { chromium } from 'playwright';
import sharp from 'sharp';

const temporary = mkdtempSync(join(tmpdir(), 'monkeyai-workbook-selection-'));
let browser, html;
before(async () => {
  const output = join(temporary, 'workbook.html');
  const conversion = spawnSync('cargo', [
    'run', '--quiet', '--manifest-path', fileURLToPath(new URL('../../crates/pure-o2p/Cargo.toml', import.meta.url)),
    '--bin', 'pure-o2p', '--', '-i', fileURLToPath(new URL('./fixtures/workbook-selection.xlsx', import.meta.url)), '-o', output,
  ], { encoding: 'utf8' });
  assert.equal(conversion.status, 0, conversion.error?.message || conversion.stderr);
  html = readFileSync(output, 'utf8');
  browser = await chromium.launch({ headless: true, ...(process.env.PLAYWRIGHT_CHANNEL ? { channel: process.env.PLAYWRIGHT_CHANNEL } : {}) });
});
after(async () => {
  await browser?.close();
  rmSync(temporary, { recursive: true, force: true });
});

// Synthetic coordinates only: A1:F1, A2:A4 and C3:E3 are merged; row 6 and column G are hidden.
for (const colorScheme of ['light', 'dark']) for (const width of [1006, 733, 390]) {
  test(`${colorScheme}/${width}: merged cells cannot expand row or column header selections`, async t => {
    const page = await browser.newPage({ colorScheme, viewport: { width, height: 600 } });
    const errors = [];
    page.on('pageerror', error => errors.push(error.message));
    t.after(async () => { await page.close(); assert.deepEqual(errors, []); });
    await page.setContent(html);
    await page.evaluate(() => Object.defineProperty(navigator, 'clipboard', { configurable: true, value: { writeText: async text => { window.copied = text; } } }));
    const cell = (r, c) => page.locator(`.sheet.active td[data-r="${r}"][data-c="${c}"]`);
    const column = c => page.locator(`.sheet.active thead th[data-c="${c}"]`);
    const row = r => page.locator('.sheet.active .row-number').filter({ hasText: new RegExp(`^${r}$`) });
    const settle = () => page.evaluate(() => new Promise(done => requestAnimationFrame(() => requestAnimationFrame(done))));
    const copy = async () => { await page.keyboard.press('Control+c'); return page.evaluate(() => window.copied.split('\n').map(line => line.split('\t'))); };
    const drag = async (from, to) => { await from.hover(); await page.mouse.down(); await to.hover(); await page.mouse.up(); };
    const formatting = () => cell(2, 2).evaluate(el => ({ style: el.getAttribute('style'), color: getComputedStyle(el).color, background: getComputedStyle(el).backgroundColor }));
    async function assertAxis(kind, lo, hi) {
      await settle();
      const state = await page.locator('.sheet.active').evaluate((view, { kind, lo, hi }) => {
        const columns = [...view.querySelectorAll('thead th[data-c]')];
        const rows = [...view.querySelectorAll('.row-number')];
        const selectedColumns = columns.filter(th => kind === 'row' || (+th.dataset.c >= lo && +th.dataset.c <= hi));
        const selectedRows = rows.filter(th => kind === 'col' || (+th.textContent >= lo && +th.textContent <= hi));
        const overlay = view.querySelector('.axis-selection');
        const rect = overlay.getBoundingClientRect();
        return {
          actual: [rect.left, rect.right, rect.top, rect.bottom],
          expected: [selectedColumns[0].getBoundingClientRect().left, selectedColumns.at(-1).getBoundingClientRect().right, selectedRows[0].getBoundingClientRect().top, selectedRows.at(-1).getBoundingClientRect().bottom],
          columns: columns.filter(th => th.classList.contains('selected')).map(th => +th.dataset.c),
          rows: rows.filter(th => th.classList.contains('selected')).map(th => +th.textContent),
          cellShadows: [...view.querySelectorAll('td.selected')].every(td => getComputedStyle(td).boxShadow === 'none'),
          pointerEvents: getComputedStyle(overlay).pointerEvents,
          edgeColor: getComputedStyle(overlay).getPropertyValue('--selection-green').trim(),
          edgeShadow: getComputedStyle(overlay, '::after').boxShadow,
          selectedHeaderWeights: [...columns, ...rows].filter(th => th.classList.contains('selected')).map(th => getComputedStyle(th).fontWeight),
        };
      }, { kind, lo, hi });
      state.actual.forEach((coordinate, i) => assert.ok(Math.abs(coordinate - state.expected[i]) < 1, `selection edge ${i} must stay on its requested row/column`));
      const indices = Array.from({ length: hi - lo + 1 }, (_, i) => lo + i).filter(i => kind === 'col' ? i !== 7 : i !== 6);
      assert.deepEqual(state.columns, kind === 'col' ? indices : []);
      assert.deepEqual(state.rows, kind === 'row' ? indices : []);
      assert.equal(state.cellShadows, true, 'merged cells must not paint outside the clipped overlay');
      assert.equal(state.pointerEvents, 'none');
      assert.equal(state.edgeColor, colorScheme === 'dark' ? '#055e2b' : '#217346');
      assert.match(state.edgeShadow, / 0px 0px 0px 1px inset$/);
      assert.ok(state.selectedHeaderWeights.every(weight => weight === '500'), 'selection must not make row/column headings bold');
      assert.equal(await page.locator('#address').inputValue(), kind === 'col' ? `${String.fromCharCode(64 + lo)}:${String.fromCharCode(64 + hi)}` : `${lo}:${hi}`);
    }
    async function assertThinSelection() {
      await settle();
      const rect = await page.locator('.selection-outline').boundingBox();
      const screenshot = await sharp(await page.screenshot()).removeAlpha().raw().toBuffer({ resolveWithObject: true });
      const pixel = (x, y) => [...screenshot.data.subarray((y * screenshot.info.width + x) * 3, (y * screenshot.info.width + x) * 3 + 3)];
      for (const [edge, vertical] of [[rect.x, true], [rect.x + rect.width, true], [rect.y, false], [rect.y + rect.height, false]]) {
        const colors = [];
        for (let n = Math.floor(edge) - 3; n <= Math.ceil(edge) + 3; n++) colors.push(vertical ? pixel(n, Math.floor(rect.y + rect.height - 5)) : pixel(Math.floor(rect.x + rect.width / 2), n));
        assert.equal(colors.filter(([r, g, b]) => g > r && g > b).length, 1, 'each selected edge must occupy exactly one pixel');
        if (colorScheme === 'light') assert.ok(colors.every(rgb => rgb.some(value => value !== 0)), 'green must replace the black border, not sit beside it');
      }
    }
    async function assertShade(inside, outside) {
      const screenshot = await sharp(await page.screenshot()).removeAlpha().raw().toBuffer({ resolveWithObject: true });
      const pixel = async locator => {
        const rect = await locator.boundingBox(), x = Math.floor(rect.x + rect.width - 10), y = Math.floor(rect.y + rect.height - 5);
        assert.ok(x >= 0 && x < screenshot.info.width && y >= 0 && y < screenshot.info.height);
        return [...screenshot.data.subarray((y * screenshot.info.width + x) * 3, (y * screenshot.info.width + x) * 3 + 3)];
      };
      assert.deepEqual(await pixel(inside), Array(3).fill(colorScheme === 'dark' ? 56 : 199));
      assert.deepEqual(await pixel(outside), Array(3).fill(colorScheme === 'dark' ? 0 : 255));
    }

    const original = await formatting();
    assert.equal(original.background, 'rgb(255, 242, 204)');
    const borders = await cell(2, 2).evaluate(td => ['Left', 'Right', 'Top', 'Bottom'].map(side => { const style = getComputedStyle(td); return [style[`border${side}Width`], style[`border${side}Style`], style[`border${side}Color`]]; }));
    assert.deepEqual(borders, Array.from({ length: 4 }, () => ['1px', 'solid', 'rgb(0, 0, 0)']), 'medium, thick, double and colored source borders must become black 1px lines');
    assert.deepEqual(await cell(10, 3).evaluate(td => { const style = getComputedStyle(td); return [style.borderLeftWidth, style.borderLeftColor]; }), ['1px', 'rgb(222, 222, 222)']);
    await cell(2, 2).click();
    await assertThinSelection();
    await column(2).click();
    await assertAxis('col', 2, 2);
    let copied = await copy();
    assert.equal(copied.length, 40);
    assert.ok(copied.every(values => values.length === 1));
    assert.equal(copied[1][0], 'B2');
    assert.equal(copied.at(-1)[0], 'B40');
    assert.deepEqual(await formatting(), original);
    await assertShade(cell(10, 2), cell(10, 3));

    await column(4).click();
    await assertAxis('col', 4, 4);
    copied = await copy();
    assert.equal(copied.length, 40);
    assert.ok(copied.every(values => values.length === 1));
    assert.equal(copied[1][0], 'D2');
    assert.equal(copied[2][0], '', 'the C3:E3 merge must not pull C or E into a D-only copy');
    await drag(column(4), column(2));
    await assertAxis('col', 2, 4);
    copied = await copy();
    assert.deepEqual(copied[1], ['B2', 'C2', 'D2']);
    await page.locator('.sheet.active').evaluate(view => { view.scrollTop = 350; view.scrollLeft = 110; });
    await assertAxis('col', 2, 4);
    await page.setViewportSize({ width: width + 57, height: 620 });
    await assertAxis('col', 2, 4);
    await page.locator('.sheet.active').evaluate(view => { view.scrollTop = view.scrollLeft = 0; });

    await row(3).click();
    await assertAxis('row', 3, 3);
    copied = await copy();
    assert.deepEqual(copied, [['', 'B3', 'C3', '', '', 'F3', '', 'H3', 'I3']], 'A2:A4 must not turn a one-row copy into three rows');
    await assertShade(cell(3, 2), cell(4, 2));
    await drag(row(4), row(2));
    await assertAxis('row', 2, 4);
    copied = await copy();
    assert.equal(copied.length, 3);
    assert.ok(copied.every(values => values.length === 9));

    await cell(2, 2).click();
    assert.equal(await page.locator('.axis-selection').count(), 0);
    assert.equal(await page.locator('.is-axis-selection').count(), 0);
    assert.equal(await page.locator('.sheet.active td.selected').count(), 1);
    assert.deepEqual(await formatting(), original);
    await cell(3, 3).click();
    assert.equal(await page.locator('.axis-selection').count(), 0);
    assert.equal(await page.locator('.selection-outline').count(), 1);
    assert.match(await page.locator('.selection-outline').evaluate(el => getComputedStyle(el, '::after').boxShadow), / 0px 0px 0px 1px inset$/);
    assert.deepEqual(await page.locator('.sheet.active thead th.selected').evaluateAll(headers => headers.map(th => +th.dataset.c)), [3, 4, 5]);
    assert.ok(await cell(3, 3).evaluate(td => td.classList.contains('selection-left') && td.classList.contains('selection-right')));
    assert.deepEqual(await copy(), [['C3', '', '']]);
    await drag(cell(2, 2), cell(3, 3));
    assert.deepEqual(await page.locator('.sheet.active thead th.selected').evaluateAll(headers => headers.map(th => +th.dataset.c)), [2, 3, 4, 5]);
    assert.equal((await copy()).length, 2);

    await page.locator('#tabs button').nth(1).click();
    assert.equal(await page.locator('.selection-outline,.is-axis-selection,.grid .selected').count(), 0);
    await page.locator('#tabs button').nth(0).click();
    await column(8).click();
    await assertAxis('col', 8, 8);
    assert.equal((await copy())[1][0], 'H2', 'hidden G must not shift H selection onto another column');
    assert.equal(await page.evaluate(() => document.documentElement.scrollWidth > innerWidth), false);
  });
}
