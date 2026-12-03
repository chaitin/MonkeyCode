import type { Locale } from './languages';

const chineseDocs = 'https://work.docs.baizhi.cloud';
const github = 'https://github.com/chaitin/MonkeyAI';
const demoAdmin = 'https://admin.demo.work.baizhi.cloud/';
const consult = 'https://baizhi.cloud/consult';

export const demoServerURL = 'https://demo.work.baizhi.cloud/';

export function isGlobalLocale(locale: Locale) {
  return locale !== 'zh-CN' && locale !== 'zh-TW';
}

export function iosStoreLink(url: string, isGlobal: boolean) {
  return isGlobal ? url.replace('/cn/app/', '/us/app/') : url;
}

export function landingLinks(locale: Locale) {
  if (isGlobalLocale(locale)) {
    return {
      docs: null,
      github,
      gettingStarted: github + '#self-host-monkeyai',
      demoAdmin: demoAdmin + '?lang=' + locale,
      webPortal: demoServerURL + '?lang=' + locale,
      consult: consult + '?lang=en-US&product=monkeyai',
    };
  }
  return { docs: chineseDocs, github: 'https://github.com/chaitin/monkeycode', gettingStarted: chineseDocs, demoAdmin, webPortal: demoServerURL, consult };
}

const englishFaqLinks = new Map([
  ['team', github + '#enterprise-grade-controls-that-keep-teamwork-on-track'],
  ['license', github + '/blob/main/LICENSE'],
  ['sales', landingLinks('en-US').consult],
  ['deployment', github + '#self-host-monkeyai'],
  ['downloads', '#clients'],
]);

export type FaqAnswerPart = string | { href: string; label: string };

export function faqAnswerParts(answer: string, locale: Locale): FaqAnswerPart[] {
  if (!isGlobalLocale(locale)) return [answer];

  const parts: FaqAnswerPart[] = [];
  let start = 0;
  for (const match of answer.matchAll(/\[([^\]\n]+)\]\[([a-z-]+)\]/g)) {
    const [reference, label, name] = match;
    const href = englishFaqLinks.get(name);
    if (!href) throw new Error('Unknown FAQ link: ' + name);
    parts.push(answer.slice(start, match.index), { href, label });
    start = match.index + reference.length;
  }
  parts.push(answer.slice(start));
  return parts;
}

export function communityCopy(t: (source: string) => string, isGlobal: boolean) {
  if (isGlobal) {
    return {
      buttonLabel: t('加入我们的 Discord'),
      title: 'Discord',
      inviteUrl: 'https://discord.gg/2pPmuyr4pP',
      image: 'discord-invite.png',
      alt: t('Discord 服务器邀请二维码'),
      hint: t('扫码加入 Discord。'),
    };
  }
  const title = t('微信交流群');
  return {
    buttonLabel: title,
    title,
    image: 'wecom-community-qr.png',
    alt: t('微信交流群二维码'),
    hint: t('微信扫码，加入交流群'),
  };
}
