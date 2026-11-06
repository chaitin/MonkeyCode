/**
 * [INPUT]: 依赖 App 根组件。
 * [OUTPUT]: 冒烟：整棵树能挂载，不因缺 Provider 或主题上下文而崩。
 * [POS]: 应用入口的最小回归；具体页面行为在 tests/ 下按组件覆盖。
 * [PROTOCOL]: 主题从 ThemeProvider 取，安全区从 SafeAreaProvider 取，两者都必须在 App 内。
 */

import React from 'react';
import ReactTestRenderer from 'react-test-renderer';

import App from '../App';

jest.mock('react-native-safe-area-context', () =>
  require('react-native-safe-area-context/jest/mock').default,
);

test('renders correctly', async () => {
  let tree!: ReactTestRenderer.ReactTestRenderer;
  try {
    await ReactTestRenderer.act(async () => {
      tree = ReactTestRenderer.create(<App />);
    });
  } finally {
    await ReactTestRenderer.act(async () => tree?.unmount());
  }
});
