import React, { useEffect, useLayoutEffect } from 'react';
import { View } from 'react-native';
import type { Route } from '../../App';
import { harmonyNativeNavigation } from './harmony-native-navigation';
import {
  publishNativePage,
  clearNativePages,
  setSheetDismissHandler,
} from './native-page-store';
import { navigationScreenName, routeIdentity } from './native-navigation';
import { routeDepth } from './page-transition';
import { useTheme } from './ThemeProvider';
import { createLogger } from '../lib/log';

const log = createLogger('harmony-navigation');
export function HarmonyPageNavigator({
  route,
  renderScene,
  renderMainPage,
  motionReduced,
  onDismissSheet,
}: {
  route: Route;
  renderScene: (route: Route) => React.ReactNode;
  renderMainPage?: (children: React.ReactNode) => React.ReactNode;
  motionReduced: boolean;
  onDismissSheet?: () => void;
}) {
  const theme = useTheme();
  const key = routeIdentity(route);
  useLayoutEffect(() => {
    publishNativePage(
      key,
      route,
      pageRoute => {
        const content = renderScene(pageRoute);
        return navigationScreenName(pageRoute) === 'tasks' && renderMainPage
          ? renderMainPage(content)
          : content;
      },
      // 栈底主页面盖在二级页下面时仍要拿到最新的抽屉、设备与账号回调。
      { live: navigationScreenName(route) === 'tasks' },
    );
  }, [key, route, renderScene, renderMainPage]);
  useLayoutEffect(() => () => clearNativePages(), []);
  // 弹层 Surface 与导航不在同一棵 React 树，通过共享通道处理遮罩关闭。
  useEffect(() => {
    setSheetDismissHandler(onDismissSheet ?? null);
    return () => setSheetDismissHandler(null);
  }, [onDismissSheet]);
  useLayoutEffect(() => {
    harmonyNativeNavigation
      ?.navigate(
        JSON.stringify({
          key,
          name: navigationScreenName(route),
          route: JSON.stringify(route),
          depth: routeDepth(route),
          background: theme.color.bg,
          reduced: motionReduced,
          reset:
            ['boot', 'intro'].includes(route.name) ||
            (route.name === 'accounts' && route.returnTo === undefined),
        }),
      )
      .catch(error => log.warn('原生导航请求失败', String(error)));
  }, [key, route, theme.color.bg, motionReduced]);
  // 主 Surface 保留全局业务服务；页面由 ArkUI NavDestination 承载。
  return <View />;
}
