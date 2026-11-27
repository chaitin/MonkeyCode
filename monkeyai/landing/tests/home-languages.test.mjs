import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { test } from 'node:test';
import { languages, preferredLanguage, homePath } from '../src/i18n/languages.ts';
import { LANGUAGE_OPTIONS } from '../../web/src/i18n/language.ts';

test('官网语言与后台一致，简体中文是唯一无前缀的首页', () => {
  assert.deepEqual(languages.map(({ code, label }) => ({ value: code, label })), LANGUAGE_OPTIONS);
  assert.deepEqual(languages.filter(item => !item.path).map(item => item.code), ['zh-CN']);
  assert.equal(new Set(languages.map(item => item.path)).size, languages.length);
});

test('先用显式偏好，再按浏览器优先级匹配，最后回退至英文', () => {
  for (const [saved, browser, expected] of [
    ['zh-CN', ['ja'], 'zh-CN'], ['ru-RU', ['en'], 'ru-RU'], ['unknown', ['nl', 'fr-CA', 'en'], 'fr-FR'],
    [null, ['zh_Hant_HK'], 'zh-TW'], [null, ['zh-Hans'], 'zh-CN'], [null, ['es-MX'], 'es-419'],
    [null, ['ar-EG'], 'ar'], [null, ['nl-NL'], 'en-US'], [null, [], 'en-US'],
  ]) assert.equal(preferredLanguage(saved, browser).code, expected);
  assert.equal(homePath('/work', preferredLanguage(null, ['zh'])), '/work/');
  assert.equal(homePath('/work/', preferredLanguage(null, ['ja'])), '/work/ja/');
});

test('九个译本覆盖相同的正文和交互词条，译文非空', async () => {
  const catalog = async name => JSON.parse(await readFile(new URL('../src/i18n/locales/' + name + '.json', import.meta.url), 'utf8'));
  const keys = Object.keys(await catalog('en-US')).sort();
  const groups = JSON.parse(await readFile(new URL('../src/i18n/islands.json', import.meta.url), 'utf8'));
  for (const { code, path } of languages) {
    if (!path) continue;
    const data = await catalog(code);
    assert.deepEqual(Object.keys(data).sort(), keys);
    for (const key of [...keys, ...Object.values(groups).flat()]) assert.ok(data[key]?.trim(), code + ': ' + key);
  }
});
