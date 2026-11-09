// Keep the real provider's initial-inset gate. The native view never sends an
// event here, reproducing a cold start with no initial onInsetsChange callback.
jest.mock('react-native-safe-area-context/src/NativeSafeAreaProvider', () => ({
  NativeSafeAreaProvider: require('react-native').View,
}));
jest.mock('react-native-safe-area-context', () => ({
  ...jest.requireActual('react-native-safe-area-context/src/SafeAreaContext'),
  initialWindowMetrics: {
    insets: { top: 62, bottom: 34, left: 0, right: 0 },
    frame: { x: 0, y: 0, width: 402, height: 874 },
  },
}));

const mockLoadApp = jest.fn();
const mockApp = jest.fn((_props: { appVersion?: string }) => null);
jest.mock('../App', () => {
  mockLoadApp();
  return { __esModule: true, default: mockApp };
});

import React from 'react';
import ReactTestRenderer from 'react-test-renderer';
import { BootstrapApp } from '../src/BootstrapApp';

it('没有首次原生安全区回调也能挂载 Splash，下一帧加载业务应用', () => {
  let nextFrame!: FrameRequestCallback;
  jest.spyOn(global, 'requestAnimationFrame').mockImplementation(callback => {
    nextFrame = callback;
    return 1;
  });
  jest.spyOn(global, 'cancelAnimationFrame').mockImplementation(() => undefined);
  let tree!: ReactTestRenderer.ReactTestRenderer;
  try {
    ReactTestRenderer.act(() => {
      tree = ReactTestRenderer.create(<BootstrapApp appVersion="9.8.7" />);
    });
    expect(mockLoadApp).not.toHaveBeenCalled();
    expect(tree.root.findAllByProps({ testID: 'splash' }).length).toBeGreaterThan(0);
    expect(tree.root.findAllByProps({ children: 'v9.8.7' }).length).toBeGreaterThan(0);
    ReactTestRenderer.act(() => nextFrame(0));
    expect(mockLoadApp).toHaveBeenCalledTimes(1);
    expect(mockApp.mock.calls[0][0].appVersion).toBe('9.8.7');
    expect(tree.root.findAllByProps({ testID: 'splash' })).toHaveLength(0);
  } finally {
    ReactTestRenderer.act(() => tree?.unmount());
    jest.restoreAllMocks();
  }
});
