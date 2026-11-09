/**
 * 首帧只加载启动画面；业务页面和服务在首帧挂载后再加载。
 * 避免整个 App 的模块初始化挡住用户设计的 RN Splash。
 * 根安全区从系统窗口快照初始化，避免缺失首次 inset 通知时整屏不渲染。
 */
import React, { useEffect, useState } from 'react';
import { StatusBar, StyleSheet, View } from 'react-native';
import {
  initialWindowMetrics,
  SafeAreaProvider,
} from 'react-native-safe-area-context';

import { SplashScreen } from './screens/SplashScreen';

interface AppProps {
  appVersion?: string;
}

export function BootstrapApp({ appVersion }: AppProps): React.JSX.Element {
  const [App, setApp] = useState<React.ComponentType<AppProps> | null>(null);

  useEffect(() => {
    const frame = requestAnimationFrame(() => {
      // 必须保留延迟 require，静态 import 会重新阻塞首帧。
      const component = require('../App').default as React.ComponentType<AppProps>;
      setApp(() => component);
    });
    return () => cancelAnimationFrame(frame);
  }, []);

  if (App) return <App appVersion={appVersion} />;
  return (
    <SafeAreaProvider initialMetrics={initialWindowMetrics}>
      <View style={styles.root}>
        <StatusBar barStyle="light-content" />
        <SplashScreen version={appVersion} />
      </View>
    </SafeAreaProvider>
  );
}

const styles = StyleSheet.create({
  root: { flex: 1, backgroundColor: '#0f0f0f' },
});
