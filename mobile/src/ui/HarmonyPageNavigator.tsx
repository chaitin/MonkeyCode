import React, { useLayoutEffect } from 'react';
import { View } from 'react-native';
import type { Route } from '../../App';
import { harmonyNativeNavigation } from './harmony-native-navigation';
import { publishNativePage, clearNativePages } from './native-page-store';
import { routeIdentity } from './native-navigation';
import { ROUTE_DEPTH } from './page-transition';
import { useTheme } from './ThemeProvider';
import { createLogger } from '../lib/log';

const log = createLogger('harmony-navigation');
export function HarmonyPageNavigator({ route, renderScene, motionReduced }: {
  route: Route;
  renderScene: (route: Route) => React.ReactNode;
  motionReduced: boolean;
}) {
  const theme = useTheme();
  const key = routeIdentity(route);
  useLayoutEffect(() => { publishNativePage(key, route, renderScene); }, [key, route, renderScene]);
  useLayoutEffect(() => () => clearNativePages(), []);
  useLayoutEffect(() => {
    harmonyNativeNavigation?.navigate(JSON.stringify({
      key, name: route.name, route: JSON.stringify(route), depth: ROUTE_DEPTH[route.name],
      background: theme.color.bg, reduced: motionReduced,
      reset: ['boot', 'intro', 'accounts'].includes(route.name),
    })).catch(error => log.warn('原生导航请求失败', String(error)));
  }, [key, route, theme.color.bg, motionReduced]);
  // 主 Surface 保留全局业务服务；页面由 ArkUI NavDestination 承载。
  return <View />;
}
