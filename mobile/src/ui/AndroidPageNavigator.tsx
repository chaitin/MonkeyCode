import React, { useEffect, useLayoutEffect, useMemo } from 'react';
import {
  requireNativeComponent,
  StyleSheet,
  type ViewProps,
} from 'react-native';
import type { Route } from '../../App';
import { navigationScreenName, routeIdentity } from './native-navigation';
import { routeDepth } from './page-transition';
import {
  publishNativePage,
  clearNativePages,
  setSheetDismissHandler,
} from './native-page-store';
import { useTheme } from './ThemeProvider';

const Host = requireNativeComponent<
  ViewProps & { request: string; background: string }
>('MonkeyPageHost');
export function AndroidPageNavigator({
  route,
  renderScene,
  renderMainPage,
  motionReduced,
  onDismissSheet,
}: {
  route: Route;
  renderScene: (route: Route) => React.ReactNode;
  /** 主页面才包抽屉；设置等独立原生页必须盖在抽屉之上。 */
  renderMainPage?: (children: React.ReactNode) => React.ReactNode;
  motionReduced: boolean;
  /** 点遮罩关闭弹层；授权页不传回调即不响应 */
  onDismissSheet?: () => void;
}) {
  const theme = useTheme();
  const key = routeIdentity(route);
  useLayoutEffect(() => {
    publishNativePage(key, route, pageRoute => {
      const content = renderScene(pageRoute);
      return navigationScreenName(pageRoute) === 'tasks' && renderMainPage
        ? renderMainPage(content)
        : content;
    });
  }, [key, route, renderScene, renderMainPage]);
  useLayoutEffect(() => () => clearNativePages(), []);
  const request = useMemo(
    () =>
      JSON.stringify({
        key,
        name: navigationScreenName(route),
        depth: routeDepth(route),
        reduced: motionReduced,
        reset:
          route.name === 'boot' ||
          route.name === 'intro' ||
          (route.name === 'accounts' && route.returnTo === undefined),
        // 弹层面板用它自己的底色；整页用页面底色，两者不能混
        background:
          route.name === 'sheet' ? theme.color.bgSubtle : theme.color.bg,
      }),
    [key, route, motionReduced, theme.color.bg, theme.color.bgSubtle],
  );
  /*
    弹层面板里的「点空白关闭」通过模块级通道送回这里。

    页面 Surface 与导航 Surface 不是同一棵 React 树，拿不到彼此的回调；
    但它们共用同一个 JS 运行时，所以这里注册处理器、面板那边调用即可，
    不必绕一次原生事件。
  */
  useEffect(() => {
    setSheetDismissHandler(onDismissSheet ?? null);
    return () => setSheetDismissHandler(null);
  }, [onDismissSheet]);
  return (
    <Host style={styles.fill} request={request} background={theme.color.bg} />
  );
}
const styles = StyleSheet.create({ fill: { flex: 1 } });
