import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { test } from 'node:test';
import { languages, localizedPath, withoutLocaleHint } from '../src/i18n/languages.ts';
import { appLinkOpenUrl } from '../src/lib/app-link-fallback.ts';

test('首页、扫码页及三份协议均保留部署前缀及页面语言', () => {
  for (const language of languages) {
    const prefix = '/site/' + (language.path ? language.path + '/' : '');
    for (const page of ['', 'app-link/scan/', 'privacy-policy/', 'user-agreement/', 'user-service/']) {
      assert.equal(localizedPath('/site/', language, '/' + page), prefix + page);
    }
  }
});

test('切换扫码页语言不改写配对参数、编码或重复键', () => {
  const query = '?v=1&secret=a%2Bb+%20&id=1&id=2';
  const withHint = '?v=1&secret=a%2Bb+%20&_landingLocale=zh-CN&id=1&id=2';
  assert.equal(withoutLocaleHint(query), query);
  assert.equal(appLinkOpenUrl(withoutLocaleHint(withHint)), 'monkeyai-mobile://pair/scan' + query);
  assert.equal(appLinkOpenUrl(withoutLocaleHint('?_landingLocale=zh-CN')), 'monkeyai-mobile://pair/scan');
});

test('九种参考译本保留全部协议章节及八条服务常见问题', async () => {
  for (const { code, path } of languages) {
    if (!path) continue;
    for (const [doc, sections] of [['privacy-policy', 10], ['user-agreement', 10], ['user-service', 5]]) {
      const file = new URL('../src/i18n/legal/' + code + '/' + doc + '.md', import.meta.url);
      const body = await readFile(file, 'utf8');
      const label = code + '/' + doc;
      assert.equal((body.match(/^## /gm) ?? []).length, sections, label);
      if (doc === 'user-service') assert.equal((body.match(/^### /gm) ?? []).length, 8, label);
      else assert.match(body, /24/u, label);
    }
  }
});
