import { languages } from '../src/i18n/languages.ts';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { test } from 'node:test';
import { communityCopy, demoServerURL, faqAnswerParts, iosStoreLink, isGlobalLocale, landingLinks } from '../src/i18n/landing-content.ts';

test('English routes onboarding and demos without exposing generic Chinese docs', () => {
  const links = landingLinks('en-US');
  assert.equal(links.docs, null);
  assert.equal(links.github, 'https://github.com/chaitin/MonkeyAI');
  assert.equal(links.gettingStarted, links.github + '#self-host-monkeyai');
  assert.equal(links.consult, 'https://baizhi.cloud/consult?lang=en-US&product=monkeyai');
  assert.equal(links.demoAdmin, 'https://admin.demo.work.baizhi.cloud/?lang=en-US');
  assert.equal(demoServerURL, 'https://demo.work.baizhi.cloud/');
});

test('English FAQ link labels lead to the resources named in each answer', async () => {
  const catalog = JSON.parse(await readFile(new URL('../src/i18n/locales/en-US.json', import.meta.url), 'utf8'));
  const links = landingLinks('en-US');
  const answers = Object.values(catalog).flatMap(answer => faqAnswerParts(answer, 'en-US'));
  const destinations = answers.filter(part => typeof part !== 'string').map(({ label, href }) => [label, href]);
  assert.deepEqual(Object.fromEntries(destinations), {
    'Get started on GitHub': links.github + '#enterprise-grade-controls-that-keep-teamwork-on-track',
    'license on GitHub': links.github + '/blob/main/LICENSE',
    'Contact sales': links.consult,
    'Self-host MonkeyAI': links.github + '#self-host-monkeyai',
    'download the app for your device': '#clients',
  });
  assert.deepEqual(faqAnswerParts('Read the license.', 'zh-CN'), ['Read the license.']);
  assert.throws(() => faqAnswerParts('[Help][missing]', 'en-US'), /Unknown FAQ link/);
});

test('Simplified Chinese keeps docs and WeChat; Global pages use the Discord invitation', async () => {
  const links = landingLinks('zh-CN');
  assert.equal(links.docs, 'https://work.docs.baizhi.cloud');
  assert.equal(links.gettingStarted, links.docs);
  assert.equal(links.demoAdmin, 'https://admin.demo.work.baizhi.cloud/');
  assert.equal(links.consult, 'https://baizhi.cloud/consult');
  const chinese = communityCopy(source => source, false);
  assert.equal(chinese.buttonLabel, '微信交流群');
  assert.equal(chinese.title, '微信交流群');
  assert.equal(chinese.image, 'wecom-community-qr.png');
  const catalog = JSON.parse(await readFile(new URL('../src/i18n/locales/en-US.json', import.meta.url), 'utf8'));
  const english = communityCopy(key => catalog[key], true);
  assert.equal(english.buttonLabel, 'Join our Discord');
  assert.equal(english.title, 'Discord');
  assert.equal(english.inviteUrl, 'https://discord.gg/2pPmuyr4pP');
  assert.equal(chinese.inviteUrl, undefined);
  assert.equal(english.image, 'discord-invite.png');
  assert.equal(english.hint, 'Scan to join our Discord.');
});

test('international editions share Global resources and pass the selected language to the demo', async () => {
  const english = landingLinks('en-US');
  for (const { code } of languages) {
    const links = landingLinks(code);
    if (code === 'zh-CN' || code === 'zh-TW') {
      assert.ok(links.docs);
      assert.equal(links.webPortal, demoServerURL);
      continue;
    }
    assert.equal(links.docs, null);
    assert.equal(links.github, english.github);
    assert.equal(links.gettingStarted, english.gettingStarted);
    assert.equal(links.consult, english.consult);
    assert.equal(new URL(links.demoAdmin).searchParams.get('lang'), code);
    assert.equal(new URL(links.webPortal).searchParams.get('lang'), code);
    const catalog = JSON.parse(await readFile(new URL('../src/i18n/locales/' + code + '.json', import.meta.url), 'utf8'));
    const parts = Object.values(catalog).flatMap(answer => faqAnswerParts(answer, code));
    const targets = parts.filter(part => typeof part !== 'string').map(part => part.href);
    const expected = ['team', 'license', 'sales', 'deployment', 'downloads'].map(id => faqAnswerParts('[link][' + id + ']', 'en-US').find(part => typeof part !== 'string').href);
    assert.deepEqual(targets, expected, code);
    assert.equal(catalog['百智办公'], 'MonkeyAI');
    assert.ok(catalog['加入我们的 Discord'].includes('Discord'));
    assert.doesNotMatch(Object.keys(catalog).join('\n'), /US\$(?:200|400)/, code);
  }
});

test('both Chinese editions keep their original links and community', () => {
  for (const code of ['zh-CN', 'zh-TW']) {
    assert.deepEqual(landingLinks(code), {
      docs: 'https://work.docs.baizhi.cloud',
      github: 'https://github.com/chaitin/monkeycode',
      gettingStarted: 'https://work.docs.baizhi.cloud',
      demoAdmin: 'https://admin.demo.work.baizhi.cloud/',
      webPortal: 'https://demo.work.baizhi.cloud/',
      consult: 'https://baizhi.cloud/consult',
    });
  }
});

test('all international FAQ sales links use the localized button label', async () => {
  for (const { code } of languages.filter(({ code }) => !code.startsWith('zh-'))) {
    const data = JSON.parse(await readFile(new URL('../src/i18n/locales/' + code + '.json', import.meta.url), 'utf8'));
    const sales = Object.values(data).flatMap(value => faqAnswerParts(value, code))
      .filter(part => typeof part !== 'string' && part.href === landingLinks(code).consult);
    assert.deepEqual(sales.map(part => part.label), [data['咨询购买']], code);
  }
});

test('both Chinese editions retain the configured App Store link and international pages use the US store', () => {
  const original = 'https://apps.apple.com/cn/app/example/id123';
  for (const { code } of languages) {
    const region = code === 'zh-CN' || code === 'zh-TW' ? 'cn' : 'us';
    assert.equal(iosStoreLink(original, isGlobalLocale(code)), `https://apps.apple.com/${region}/app/example/id123`, code);
  }
  assert.equal(iosStoreLink('', true), '');
});
