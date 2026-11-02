import React, { useLayoutEffect, useMemo } from 'react';
import { requireNativeComponent, StyleSheet, type ViewProps } from 'react-native';
import type { Route } from '../../App';
import { routeIdentity } from './native-navigation';
import { ROUTE_DEPTH } from './page-transition';
import { publishNativePage, clearNativePages } from './native-page-store';
import { useTheme } from './ThemeProvider';

const Host = requireNativeComponent<ViewProps & { request: string; background: string }>('MonkeyPageHost');
export function AndroidPageNavigator({ route, renderScene, motionReduced }: {
  route: Route;
  renderScene: (route: Route) => React.ReactNode;
  motionReduced: boolean;
}) {
  const theme = useTheme();
  const key = routeIdentity(route);
  useLayoutEffect(() => { publishNativePage(key, route, renderScene); }, [key, route, renderScene]);
  useLayoutEffect(() => () => clearNativePages(), []);
  const request = useMemo(() => JSON.stringify({
    key, name: route.name, depth: ROUTE_DEPTH[route.name], reduced: motionReduced,
    reset: route.name === 'boot' || route.name === 'intro' || route.name === 'accounts',
  }), [key, route.name, motionReduced]);
  return <Host style={styles.fill} request={request} background={theme.color.bg} />;
}
const styles = StyleSheet.create({ fill: { flex: 1 } });
