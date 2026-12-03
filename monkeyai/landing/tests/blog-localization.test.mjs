import assert from 'node:assert/strict';
import { readdir, readFile } from 'node:fs/promises';
import { test } from 'node:test';
import { languages } from '../src/i18n/languages.ts';
import { isGlobalLocale } from '../src/i18n/landing-content.ts';

test('each blog article has a translation in every supported language and appropriate deployment links', async () => {
  const blog = new URL('../src/blog/', import.meta.url);
  const entries = await readdir(blog, { withFileTypes: true });
  const articles = entries.filter(entry => entry.isDirectory());
  assert.ok(articles.length > 0);
  for (const article of articles) {
    for (const { code } of languages) {
      const document = new URL(article.name + '/' + code + '.md', blog);
      const markdown = await readFile(document, 'utf8');
      assert.match(markdown, /^title: .+/m, document.href);
      assert.match(markdown, /^summary: .+/m, document.href);
      if (isGlobalLocale(code)) {
        assert.doesNotMatch(markdown, /\]\(https?:\/\/work\.docs\.baizhi\.cloud\b/, document.href);
      }
    }
  }
});

test('every international contract walkthrough has the example and four checks', async () => {
  for (const { code } of languages.filter(({ code }) => isGlobalLocale(code))) {
    const file = new URL('../src/blog/workbuddy-self-hosted-alternative/' + code + '.md', import.meta.url);
    const text = await readFile(file, 'utf8');
    assert.match(text, /PO-DEMO-27/, code);
    assert.equal(text.split('\n').filter(line => line.startsWith('|')).length, 6, code);
    assert.ok(text.includes('](../../#deployment)'), code);
  }
});
