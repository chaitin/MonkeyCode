jest.mock(
  'react-native-safe-area-context',
  () => require('react-native-safe-area-context/jest/mock').default,
);
jest.mock('@react-native-async-storage/async-storage', () =>
  require('@react-native-async-storage/async-storage/jest'),
);
import React from 'react';
import ReactTestRenderer, { act } from 'react-test-renderer';
import { Image, NativeModules, Platform, StyleSheet, Text } from 'react-native';
import {
  AppearanceScreen,
  ACCENT_ORDER,
  appearanceSummary,
  themeModeLabel,
} from '../src/screens/AppearanceScreen';
import {
  resetUIForTests,
  uiSnapshot,
  setAccent,
  setChatBackground,
  setChatBackgroundOpacity,
  UI_KEYS,
  setUserMarkdown,
  loadUI,
} from '../src/store/ui';
import AsyncStorage from '@react-native-async-storage/async-storage';
import { Slider } from 'heroui-native/slider';
import {
  ConversationBackground,
  useConversationBackground,
} from '../src/components/ConversationBackground';

beforeEach(async () => {
  await AsyncStorage.clear();
  resetUIForTests();
});
test('appearance label helpers preserve the existing names', () => {
  expect(themeModeLabel('follow')).toBe('跟随系统');
  expect(appearanceSummary('dark', 'ink')).toBe('深色 · 墨色');
});
test('appearance uses HeroUI buttons to persist mode, and has no theme-style or interaction switches', async () => {
  let tree!: ReactTestRenderer.ReactTestRenderer;
  await act(async () => {
    tree = ReactTestRenderer.create(
      React.createElement(AppearanceScreen, { onBack() {} }),
    );
  });
  const button = tree.root.findAll(
    n =>
      n.props.testID === 'appearance-mode-light' &&
      typeof n.props.onPress === 'function',
  )[0];
  await act(async () => button.props.onPress());
  expect(uiSnapshot().themeMode).toBe('light');
  const labels = tree.root.findAllByType(Text).map(n => n.props.children);
  expect(labels).toContain('自定义背景');
  expect(labels).not.toContain('主题风格');
  expect(labels).not.toContain('精简动效');
  expect(labels).not.toContain('自定义主题色');
  expect(ACCENT_ORDER).toHaveLength(8);
  for (const key of ACCENT_ORDER)
    expect(
      tree.root.findAll(n => n.props.testID === `appearance-accent-${key}`)
        .length,
    ).toBeGreaterThan(0);
  await act(async () => tree.unmount());
});
test('stored custom colors no longer affect the selected preset', async () => {
  await AsyncStorage.setItem('ui.accent', 'clay');
  await AsyncStorage.setItem('ui.customAccent', '#ffffff');
  await loadUI();
  expect(uiSnapshot().accent).toBe('clay');
  expect(uiSnapshot()).not.toHaveProperty('customAccent');
  setAccent('blue');
  expect(uiSnapshot().accent).toBe('blue');
});
test('background and message Markdown survive reloading local preferences', async () => {
  setChatBackground('file:///app/background.jpg');
  setUserMarkdown(true);
  await Promise.resolve();
  resetUIForTests();
  await loadUI();
  expect(uiSnapshot()).toMatchObject({
    chatBackground: 'file:///app/background.jpg',
    userMarkdown: true,
  });
});

test('a saved background survives iOS data-container relocation without reselecting the photo', async () => {
  const previousModule = NativeModules.MonkeyFileTransfer;
  const previousOS = Platform.OS;
  try {
    Platform.OS = 'ios';
    NativeModules.MonkeyFileTransfer = {
      pick() {},
      documentsDirectory:
        'file:///var/mobile/Containers/Data/Application/OLD/Documents/',
    };
    setChatBackground(
      'file:///var/mobile/Containers/Data/Application/OLD/Documents/avatars/photo.jpg',
    );
    await Promise.resolve();
    NativeModules.MonkeyFileTransfer.documentsDirectory =
      'file:///var/mobile/Containers/Data/Application/NEW/Documents/';
    resetUIForTests();
    await loadUI();
    expect(uiSnapshot().chatBackground).toBe(
      'file:///var/mobile/Containers/Data/Application/NEW/Documents/avatars/photo.jpg',
    );
  } finally {
    NativeModules.MonkeyFileTransfer = previousModule;
    Platform.OS = previousOS;
  }
});

test('background concentration uses HeroUI, updates preview and conversation immediately, and survives restart', async () => {
  setChatBackground('file:///app/background.jpg');
  function Background() {
    const { background } = useConversationBackground();
    return React.createElement(ConversationBackground, { source: background });
  }
  let tree!: ReactTestRenderer.ReactTestRenderer;
  await act(async () => {
    tree = ReactTestRenderer.create(
      React.createElement(
        React.Fragment,
        null,
        React.createElement(AppearanceScreen, { onBack() {} }),
        React.createElement(Background),
      ),
    );
  });
  try {
    const slider = tree.root.findByType(Slider);
    expect(slider.props.minValue).toBe(10);
    expect(slider.props.maxValue).toBe(50);
    expect(slider.props.value).toBe(16);
    await act(async () => slider.props.onChange(37));
    expect(uiSnapshot().chatBackgroundOpacity).toBe(0.37);
    for (const id of [
      'appearance-background-preview',
      'conversation-background',
    ]) {
      const image = tree.root
        .findAllByType(Image)
        .find(node => node.props.testID === id)!;
      expect(StyleSheet.flatten(image.props.style).opacity).toBe(0.37);
    }
  } finally {
    await act(async () => tree.unmount());
  }
  resetUIForTests();
  await loadUI();
  expect(uiSnapshot().chatBackgroundOpacity).toBe(0.37);
});

test.each([
  [null, 0.16],
  ['', 0.16],
  ['bad', 0.16],
  ['NaN', 0.16],
  ['Infinity', 0.16],
  ['-1', 0.1],
  ['2', 0.5],
  ['0.234', 0.23],
])(
  'saved background opacity %s restores a valid concentration',
  async (stored, expected) => {
    if (stored !== null)
      await AsyncStorage.setItem(UI_KEYS.chatBackgroundOpacity, stored);
    await loadUI();
    expect(uiSnapshot().chatBackgroundOpacity).toBe(expected);
  },
);

test('background opacity setter clamps the range and keeps the choice after removing the image', () => {
  setChatBackgroundOpacity(0.01);
  expect(uiSnapshot().chatBackgroundOpacity).toBe(0.1);
  setChatBackgroundOpacity(0.99);
  expect(uiSnapshot().chatBackgroundOpacity).toBe(0.5);
  setChatBackground(null);
  expect(uiSnapshot().chatBackgroundOpacity).toBe(0.5);
});
