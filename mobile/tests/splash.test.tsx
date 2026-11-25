/**
 * [INPUT]: 依赖 src/lib/app-name 的纯函数与 src/screens/SplashScreen。
 * [OUTPUT]: 覆盖语言到应用名的映射与启动页渲染。
 * [POS]: 启动页的回归；不涉及真实计时器与原生窗口。
 * [PROTOCOL]: 改名规则见 src/lib/app-name.ts 头部。
 */

import React from 'react';
import ReactTestRenderer from 'react-test-renderer';
import { Platform, StyleSheet } from 'react-native';
import { ThemeProvider } from '../src/ui/ThemeProvider';

import {
  appNameForLocale,
  NAME_DEFAULT,
  NAME_ZH,
} from '../src/lib/app-name';
import { SPLASH_VERSION, SplashScreen } from '../src/screens/SplashScreen';
import { OEM } from '../src/oem';
import { currentLocale, setLocale } from '../src/i18n';
import { installLocales } from '../src/i18n/locales';
import { welcomeAppName } from '../src/lib/app-name';

describe('appNameForLocale', () => {
  it('简繁港都用中文名', () => {
    expect(appNameForLocale('zh-CN')).toBe(NAME_ZH);
    expect(appNameForLocale('zh-TW')).toBe(NAME_ZH);
    expect(appNameForLocale('zh-HK')).toBe(NAME_ZH);
  });

  it('Android 的下划线写法同样识别', () => {
    expect(appNameForLocale('zh_CN')).toBe(NAME_ZH);
    expect(appNameForLocale('zh_Hant_TW')).toBe(NAME_ZH);
  });

  it('裸 zh 也算中文', () => {
    expect(appNameForLocale('zh')).toBe(NAME_ZH);
  });

  it('其他语言用英文名', () => {
    expect(appNameForLocale('en-US')).toBe(NAME_DEFAULT);
    expect(appNameForLocale('ja-JP')).toBe(NAME_DEFAULT);
    expect(appNameForLocale('de')).toBe(NAME_DEFAULT);
  });

  it('取不到 locale 时退回英文名，不抛错', () => {
    expect(appNameForLocale(null)).toBe(NAME_DEFAULT);
    expect(appNameForLocale(undefined)).toBe(NAME_DEFAULT);
    expect(appNameForLocale('')).toBe(NAME_DEFAULT);
  });

  it('大小写不敏感', () => {
    expect(appNameForLocale('ZH-cn')).toBe(NAME_ZH);
  });
});

describe('SplashScreen', () => {
  it('无 OEM 时法语启动标语与繁体欢迎页名称都沿用原翻译', () => {
    expect(OEM).toBeNull();
    installLocales();
    const previous = currentLocale();
    let tree: ReactTestRenderer.ReactTestRenderer | undefined;
    try {
      setLocale('zh-TW');
      expect(welcomeAppName()).toBe('百智辦公');
      setLocale('fr-FR');
      ReactTestRenderer.act(() => { tree = ReactTestRenderer.create(<SplashScreen />); });
      expect(JSON.stringify(tree!.toJSON())).toContain("Espace de travail IA d'entreprise");
    } finally {
      ReactTestRenderer.act(() => tree?.unmount());
      setLocale(previous);
    }
  });
  it('iOS 读取浅色和缩放偏好后仍保持原生启动页的深色品牌样式', () => {
    jest.replaceProperty(Platform, 'OS', 'ios');
    let tree!: ReactTestRenderer.ReactTestRenderer;
    try {
      ReactTestRenderer.act(() => {
        tree = ReactTestRenderer.create(<SplashScreen />);
      });
      const before = StyleSheet.flatten(tree.root.findByProps({ testID: 'splash' }).props.style);
      ReactTestRenderer.act(() => {
        tree.update(<ThemeProvider mode="light" displayScale="compact"><SplashScreen /></ThemeProvider>);
      });
      const after = StyleSheet.flatten(tree.root.findByProps({ testID: 'splash' }).props.style);
      expect(after.backgroundColor).toBe('#0f0f0f');
      expect(after.backgroundColor).toBe(before.backgroundColor);
      const hint = tree.root.findAllByProps({ children: '正在恢复上次会话' })[0];
      expect(StyleSheet.flatten(hint.props.style).fontSize).toBe(10);
    } finally {
      ReactTestRenderer.act(() => tree?.unmount());
      jest.restoreAllMocks();
    }
  });

  it('渲染图标、应用名与版本号', () => {
    let tree: ReactTestRenderer.ReactTestRenderer | null = null;
    ReactTestRenderer.act(() => {
      tree = ReactTestRenderer.create(<SplashScreen />);
    });
    const root = (tree as unknown as ReactTestRenderer.ReactTestRenderer).root;

    expect(root.findAll(node => node.props.testID === 'splash').length).toBeGreaterThan(0);
    expect(
      root.findAll(node => node.props.testID === 'splash-name').length,
    ).toBeGreaterThan(0);

    // 原型里只有一张品牌图；背景是纯色，不再有渐变海报
    const images = root.findAll(node => node.type === ('Image' as never));
    expect(images.length).toBeGreaterThanOrEqual(1);
    expect(SPLASH_VERSION).toMatch(/^v\d+\.\d+\.\d+$/);
  });

  it('品牌图不进无障碍树，读屏不会停在装饰上', () => {
    let tree: ReactTestRenderer.ReactTestRenderer | null = null;
    ReactTestRenderer.act(() => {
      tree = ReactTestRenderer.create(<SplashScreen />);
    });
    const root = (tree as unknown as ReactTestRenderer.ReactTestRenderer).root;
    const images = root.findAll(node => node.type === ('Image' as never));
    for (const image of images) {
      expect(image.props.accessible).toBe(false);
    }
  });
});
