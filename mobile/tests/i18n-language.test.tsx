/**
 * [INPUT]: 依赖 LanguageSettings、store/ui 与 i18n 核心。
 * [OUTPUT]: 覆盖语言列表、点选切换、偏好落盘与「当前使用」唯一标记。
 * [POS]: 语言页的行为回归；切了不动或没落盘都是用户能立刻察觉的故障。
 * [PROTOCOL]: 行与分区的呈现由 ui/settings 自己的测试覆盖；这里换成轻量替身，
 *             只验证本页行为，避免被 HeroUI 动画/主题上下文绑住。
 */
import React from 'react';
import ReactTestRenderer from 'react-test-renderer';

import { LanguageSettings } from '../src/screens/LanguageSettings';
import { installLocales } from '../src/i18n/locales';
import { setLocale, t } from '../src/i18n';
import {
  loadUI,
  resetUIForTests,
  setLocalePreference,
  uiSnapshot,
} from '../src/store/ui';

// 这个版本没有官方 jest mock 目录；给存储装一份内存实现。
jest.mock('@react-native-async-storage/async-storage', () => {
  const store = new Map<string, string>();
  const api = {
    setItem: async (k: string, v: string) => { store.set(k, v); },
    getItem: async (k: string) => store.get(k) ?? null,
    getMany: async (keys: string[]) =>
      Object.fromEntries(keys.map(k => [k, store.get(k) ?? null])),
    setMany: async (entries: Record<string, string>) => {
      for (const [k, v] of Object.entries(entries)) store.set(k, v);
    },
    removeItem: async (k: string) => { store.delete(k); },
    removeMany: async (keys: string[]) => { keys.forEach(k => store.delete(k)); },
    getAllKeys: async () => [...store.keys()],
    clear: async () => { store.clear(); },
  };
  return { __esModule: true, default: api, ...api };
});

jest.mock('../src/ui/settings/SettingsRow', () => {
  const R = require('react');
  const { Pressable: P, Text: T } = require('react-native');
  return {
    SettingsRow: ({ label, value, onPress, testID }: any) =>
      R.createElement(
        P,
        { testID, onPress },
        R.createElement(T, null, label),
        value ? R.createElement(T, null, value) : null,
      ),
  };
});

jest.mock('../src/ui/settings/SettingsSection', () => {
  const R = require('react');
  const { View: V, Text: T } = require('react-native');
  return {
    SettingsSection: ({ label, children }: any) =>
      R.createElement(V, null, label ? R.createElement(T, null, label) : null, children),
  };
});

beforeAll(() => installLocales());

beforeEach(async () => {
  resetUIForTests();
  setLocale('zh-CN');
});

let mounted: ReactTestRenderer.ReactTestRenderer | undefined;
afterEach(async () => {
  await ReactTestRenderer.act(async () => mounted?.unmount());
  mounted = undefined;
});

async function renderPage() {
  let tree!: ReactTestRenderer.ReactTestRenderer;
  await ReactTestRenderer.act(async () => {
    tree = ReactTestRenderer.create(<LanguageSettings />);
  });
  mounted = tree;
  return tree;
}

function allText(tree: ReactTestRenderer.ReactTestRenderer): string[] {
  const out: string[] = [];
  const walk = (node: ReactTestRenderer.ReactTestInstance) => {
    for (const child of node.children) {
      if (typeof child === 'string') out.push(child);
      else walk(child);
    }
  };
  walk(tree.root);
  return out;
}

async function press(tree: ReactTestRenderer.ReactTestRenderer, testID: string) {
  const row = tree.root.findByProps({ testID });
  await ReactTestRenderer.act(async () => {
    row.props.onPress?.();
  });
}

/** 等一轮微任务，让 fire-and-forget 的写盘落地。 */
const settle = () => new Promise(resolve => setTimeout(resolve, 0));

const LABELS = [
  '简体中文',
  '繁體中文（台灣）',
  '繁體中文（香港）',
  'English',
  '日本語',
  '한국어',
  'Français',
  'ไทย',
  'Русский',
];

describe('语言设置页', () => {
  it('列出全部九种语言，标签用各自语言书写', async () => {
    const texts = allText(await renderPage());
    for (const label of LABELS) expect(texts).toContain(label);
  });

  it('当前语言标「当前使用」，且只标一项', async () => {
    const texts = allText(await renderPage());
    expect(texts.filter(x => x === '当前使用')).toHaveLength(1);
  });

  it('点选后立刻切到该语言', async () => {
    const tree = await renderPage();
    await press(tree, 'settings-locale-en-US');
    expect(uiSnapshot().locale).toBe('en-US');
  });

  it('切换后界面文案立即变成该语言', async () => {
    const tree = await renderPage();
    expect(allText(tree)).toContain('界面语言');
    await press(tree, 'settings-locale-en-US');
    const after = allText(tree);
    expect(after).toContain('Interface language');
    expect(after).not.toContain('界面语言');
  });

  it('写盘后重新加载仍是所选语言', async () => {
    const tree = await renderPage();
    await press(tree, 'settings-locale-ja-JP');
    await settle();
    await ReactTestRenderer.act(async () => {
      resetUIForTests();
      await loadUI();
    });
    expect(uiSnapshot().locale).toBe('ja-JP');
  });

  it('点已选中的语言不会改掉已存的语言', async () => {
    setLocalePreference('zh-CN');
    const tree = await renderPage();
    await press(tree, 'settings-locale-zh-CN');
    expect(uiSnapshot().locale).toBe('zh-CN');
  });

  it('切换后「当前使用」跟着移动，仍然只有一处', async () => {
    const tree = await renderPage();
    await press(tree, 'settings-locale-ja-JP');
    const texts = allText(tree);
    expect(texts.filter(x => x === '使用中')).toHaveLength(1);
    expect(texts).not.toContain('当前使用');
  });

  it('九个语种都能取到文案，不出现键名回退', () => {
    const locales = ['zh-CN','zh-TW','zh-HK','en-US','ja-JP','ko-KR','fr-FR','th-TH','ru-RU'] as const;
    for (const locale of locales) {
      setLocale(locale);
      const cancel = t('common.cancel');
      expect(cancel).not.toBe('common.cancel');
      expect(cancel.trim().length).toBeGreaterThan(0);
    }
  });
});
