import React, { useEffect, useMemo, useState, useSyncExternalStore } from 'react';
import { ActivityIndicator, DeviceEventEmitter, NativeModules, Platform, View, StyleSheet } from 'react-native';
import { SafeAreaProvider } from 'react-native-safe-area-context';
import { useUI } from '../store/ui';
import { ThemeProvider, useTheme } from './ThemeProvider';
import { HeaderEffectsContext } from './header-effects';
import { nativePageContent, nativePageSnapshot, subscribeNativePages } from './native-page-store';
import { harmonyNativeNavigation } from './harmony-native-navigation';
import { useKeyboardHeight } from './keyboard';
import { nativePageBottomInset } from './native-page-inset';
import { createLogger } from '../lib/log';

const keyboardLog = createLogger('native-page-keyboard');

function Content({ pageKey }: { pageKey: string }) {
  useSyncExternalStore(subscribeNativePages, nativePageSnapshot);
  const theme = useTheme();
  const ready = useNativePageReady(pageKey);
  const keyboard = useKeyboardHeight();
  const [pageHeight, setPageHeight] = useState(0);
  // 鸿蒙页面在独立的 ArkUI 容器中，仅自行让键盘；导航安全区由贴底控件处理。
  // 这里不能再加 insets.bottom，否则列表被截断、输入框重复让位。
  const harmonyPad = useMemo(
    () => ((Platform.OS as string) === 'harmony'
      ? { paddingBottom: nativePageBottomInset(String(Platform.OS), keyboard) }
      : null),
    [keyboard],
  );
  useEffect(() => {
    if ((Platform.OS as string) === 'harmony' && pageHeight > 0) {
      keyboardLog.info('页面键盘布局', {
        pageKey, pageHeight, keyboardHeight: keyboard,
        paddingBottom: nativePageBottomInset('harmony', keyboard),
      });
    }
  }, [pageKey, pageHeight, keyboard]);
  return <View onLayout={event => setPageHeight(event.nativeEvent.layout.height)} style={[styles.fill, { backgroundColor: theme.color.bg }, harmonyPad]}>
    <HeaderEffectsContext.Provider value={ready}>
      {ready ? nativePageContent(pageKey) : <View testID="native-chat-loading" style={styles.loading}><ActivityIndicator color={theme.color.textMuted} accessibilityLabel="正在加载对话" /></View>}
    </HeaderEffectsContext.Provider>
  </View>;
}

/** 以原生动画完成回执为准，不用猜测动画时长的 JS 定时器。 */
export function useNativePageReady(pageKey: string): boolean {
  const deferred = pageKey.startsWith('chat:');
  const [readyKey, setReadyKey] = useState<string | null>(null);
  useEffect(() => {
    if (!deferred) return;
    let active = true;
    const subscription = DeviceEventEmitter.addListener('MonkeyNativePageReady', (key: string) => {
      if (active && key === pageKey) setReadyKey(pageKey);
    });
    // 先订阅再查快照：Surface 启动较慢时，动画回执可能先于 React effect。
    const module = harmonyNativeNavigation ?? NativeModules.NativePageTrial;
    module.isPageReady(pageKey).then((ready: boolean) => {
      if (active && ready) setReadyKey(pageKey);
    }).catch(() => undefined);
    return () => { active = false; subscription.remove(); };
  }, [deferred, pageKey]);
  return !deferred || readyKey === pageKey;
}

/** 页面根不再次启动 AppShell；认证和目录服务在主 Surface 中只有一份。 */
export function NativePage({ pageKey }: { pageKey: string }) {
  const ui = useUI();
  return <SafeAreaProvider><ThemeProvider mode={ui.themeMode} accent={ui.accent} displayScale={ui.displayScale} motionReduced={ui.motionReduced}>
    <Content pageKey={pageKey} />
  </ThemeProvider></SafeAreaProvider>;
}
const styles = StyleSheet.create({ fill: { flex: 1 }, loading: { flex: 1, alignItems: 'center', justifyContent: 'center' } });
