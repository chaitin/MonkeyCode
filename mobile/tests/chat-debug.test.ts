jest.mock('@react-native-async-storage/async-storage', () =>
  require('@react-native-async-storage/async-storage/jest'),
);
import { allowsBottomScroll } from '../src/ui/use-chat-scroll';
import { CHAT_DEBUG_DEFAULTS, loadUI, resetUIForTests, setChatDebug, uiSnapshot } from '../src/store/ui';

it('入口和日志默认关闭，隐藏入口不会丢失本机实验组合', async () => {
  resetUIForTests();
  expect(uiSnapshot().chatDebug.visible).toBe(false);
  expect(uiSnapshot().chatDebug.logging).toBe(false);
  setChatDebug('visible', true);
  setChatDebug('history', false);
  setChatDebug('logging', true);
  setChatDebug('visible', false);
  resetUIForTests();
  await loadUI();
  expect(uiSnapshot().chatDebug).toEqual({ ...CHAT_DEBUG_DEFAULTS, history: false, logging: true });
});

it('禁用单一来源不影响显式回底或其他来源', () => {
  const groups = { geometry: ['content', 'viewport'], lifecycle: ['initial-bottom', 'resume', 'messages', 'tail-length'], interaction: ['interaction'] };
  for (const [disabled, sources] of Object.entries(groups)) {
    const flags = { ...CHAT_DEBUG_DEFAULTS, [disabled]: false };
    for (const source of [...Object.values(groups).flat(), 'back-to-bottom']) {
      expect(allowsBottomScroll(source, flags)).toBe(!sources.includes(source));
    }
  }
});
