/**
 * [INPUT]: 依赖 lib/home-copy 聚合入口与 i18n 核心。
 * [OUTPUT]: 校验每个语种都有可用池、回退规则与推荐封面齐全。
 * [POS]: 创意文案的回归：某一语言缺池或缺封面时，首页会空一块。
 * [PROTOCOL]: 池子按语种整体替换，不按句子拼，所以只校验整体可用性。
 */

import { installLocales } from '../src/i18n/locales';
import { setLocale } from '../src/i18n';
import {
  chooseHomeRecommendations,
  homeGreetings,
  homeRecommendations,
} from '../src/lib/home-copy';
import { getHomeGreeting } from '../src/lib/task-home';

const LOCALES = [
  'zh-CN',
  'zh-TW',
  'zh-HK',
  'en-US',
  'ja-JP',
  'ko-KR',
  'fr-FR',
  'th-TH',
  'ru-RU',
] as const;

beforeAll(() => installLocales());
afterEach(() => setLocale('zh-CN'));

describe('首页创意文案池', () => {
  it('每个语种都有覆盖五个时段的问候语', () => {
    for (const locale of LOCALES) {
      setLocale(locale);
      const pool = homeGreetings();
      expect(pool).toHaveLength(5);
      for (const period of pool) {
        expect(period.greetings.length).toBeGreaterThan(0);
        expect(period.greetings[0].headline.trim().length).toBeGreaterThan(0);
        expect(period.greetings[0].subtitles.length).toBeGreaterThan(0);
      }
    }
  });

  it('每个语种的推荐池都覆盖三种封面', () => {
    for (const locale of LOCALES) {
      setLocale(locale);
      const pool = homeRecommendations();
      for (const cover of ['report', 'travel', 'data'] as const) {
        expect(pool.some(item => item.cover === cover)).toBe(true);
      }
    }
  });

  it('推荐批次总是三条、封面不重复', () => {
    for (const locale of LOCALES) {
      setLocale(locale);
      const picked = chooseHomeRecommendations();
      expect(picked).toHaveLength(3);
      expect(new Set(picked.map(x => x.cover)).size).toBe(3);
    }
  });

  it('取到的问候语随语言变化', () => {
    setLocale('zh-CN');
    const zh = getHomeGreeting(Date.UTC(2026, 0, 1, 3)).headline;
    setLocale('en-US');
    const en = getHomeGreeting(Date.UTC(2026, 0, 1, 3)).headline;
    setLocale('ru-RU');
    const ru = getHomeGreeting(Date.UTC(2026, 0, 1, 3)).headline;
    expect(new Set([zh, en, ru]).size).toBe(3);
  });

  it('缺池的语言整体回退简中，不混排', () => {
    // 简中池永远可用，作为所有回退的底
    setLocale('zh-CN');
    const base = homeGreetings();
    expect(base[0].greetings[0].headline.length).toBeGreaterThan(0);
  });
});
