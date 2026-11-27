/** 共用导航 API；鸿蒙由 Metro harmony.alias 切到适配包。 */
import React, {
  useContext,
  useCallback,
  useLayoutEffect,
  useRef,
  useState,
} from 'react';
import { NativeModules, Platform, StyleSheet, View } from 'react-native';
import {
  NavigationContainer,
  StackActions,
  useNavigationContainerRef,
  type ParamListBase,
} from '@react-navigation/native';
import { createNativeStackNavigator } from '@react-navigation/native-stack';
import type { Route } from '../../App';
import { haptic } from '../lib/haptics';
import {
  ROUTE_DEPTH,
  isSettingsRoute,
  isAccountManagementRoute,
} from './page-transition';
import {
  navigationOperation,
  navigationScreenName,
  routeIdentity,
  sheetKind,
} from './native-navigation';
import { useTheme } from './ThemeProvider';
import { NATIVE_SHEET_TOP_INSET } from './sheet-geometry';
import { useIsFocused } from '@react-navigation/native';
import { HeaderEffectsContext } from './header-effects';
import { AndroidPageNavigator } from './AndroidPageNavigator';
import { HarmonyPageNavigator } from './HarmonyPageNavigator';
import { harmonyNativeNavigation } from './harmony-native-navigation';

const Stack = createNativeStackNavigator<ParamListBase>();
const names = Object.keys(ROUTE_DEPTH).filter(
  name => name !== 'chat' && name !== 'newTask',
);

function SceneEffects({
  transitioning,
  children,
}: {
  transitioning: boolean;
  children: React.ReactNode;
}) {
  const focused = useIsFocused();
  const parentEffects = useContext(HeaderEffectsContext);
  return (
    <HeaderEffectsContext.Provider
      value={parentEffects && focused && !transitioning}
    >
      {children}
    </HeaderEffectsContext.Provider>
  );
}

/**
 * 鸿蒙端跳过 native-stack 的开关（诊断与兜底）。
 *
 * 鸿蒙的 `@react-native-ohos/react-native-screens@4.9.1` 是在上游 4.17.1 之上
 * 部分移植的：组件代码有相当一部分直接来自上游，原生侧却是 4.9.1。
 * 两者一旦对不上，ScreenStack 会渲染出一个不占位的空壳——表现为启动页
 * 淡出后整屏纯黑，而 JS 完全没有报错（release 下没有 RedBox）。
 *
 * 置为 true 时这里不走原生栈，只渲染当前路由的页面：没有转场动画，
 * 但至少能看到界面，也用来三分「问题在栈还是在页面」。
 */
const HARMONY_SIMPLE_STACK = (Platform.OS as string) === 'harmony';

function LegacyRouteNavigator({
  route,
  onRouteChange,
  renderScene,
  motionReduced,
  gesturesEnabled,
}: {
  route: Route;
  onRouteChange: (route: Route) => void;
  renderScene: (route: Route) => React.ReactNode;
  motionReduced: boolean;
  gesturesEnabled: boolean;
  /**
   * 点弹层遮罩时关闭它（授权页除外）。
   *
   * 只有自建的页面容器需要：native-stack 的 formSheet 由系统处理点外关闭，
   * 只在三端共用的 props 类型里声明，这个旧实现不消费它。
   */
  onDismissSheet?: () => void;
  /** 独立主页面 Surface 内的抽屉；二级页不包裹。 */
  renderMainPage?: (children: React.ReactNode) => React.ReactNode;
}) {
  const navigation = useNavigationContainerRef<ParamListBase>();
  const [ready, setReady] = useState(false);
  const [transitioning, setTransitioning] = useState(false);
  const initial = useRef(route).current;
  const theme = useTheme();
  const syncing = useRef(false);
  // dispatch 的状态通知异步到达，不能在 dispatch 返回时立即解除保护。
  const pendingRoute = useRef<string | null>(null);

  /**
   * 鸿蒙的简化栈：只画当前路由。
   *
   * 这里必须放在所有 Hook 之后，且不能提前 return —— 否则 Hook 顺序会变。
   * 所以做成「两条渲染分支、共享同一批 Hook」的下面的 return。
   */
  const simple = HARMONY_SIMPLE_STACK;

  useLayoutEffect(() => {
    if (!ready) return;
    const current = navigation.getCurrentRoute()?.params as Route | undefined;
    if (JSON.stringify(current) === JSON.stringify(route)) return;
    const history =
      navigation.getRootState()?.routes.map(item => item.params as Route) ?? [];
    const operation = navigationOperation(history, route);
    pendingRoute.current = JSON.stringify(route);
    syncing.current = true;
    if (operation.type === 'reset') {
      navigation.resetRoot({
        index: 0,
        routes: [{ name: navigationScreenName(route), params: route }],
      });
    } else if (operation.type === 'params') {
      navigation.replaceParams(route);
    } else if (operation.type === 'pop') {
      navigation.dispatch(StackActions.pop(operation.count));
      navigation.replaceParams(route);
    } else {
      navigation.dispatch(
        StackActions[operation.type](navigationScreenName(route), route),
      );
    }
    syncing.current = false;
  }, [navigation, ready, route]);

  const reportRoute = useCallback(() => {
    if (syncing.current) return;
    const current = navigation.getCurrentRoute()?.params as Route | undefined;
    if (pendingRoute.current !== null) {
      if (JSON.stringify(current) === pendingRoute.current)
        pendingRoute.current = null;
      // 这是对程序跳转的确认，不是用户返回；旧的异步通知更不能回写 App。
      return;
    }
    if (current) {
      /*
        走到这里说明栈自己变了、且不是程序跳转：iOS 的边缘滑动手势返回。
        页面上的返回按钮与 Android 硬件返回都会先经过 App（那里已经震过），
        所以只有这条路径需要补一记轻反馈。
      */
      haptic('light');
      onRouteChange(current);
    }
  }, [navigation, onRouteChange]);

  /*
    鸿蒙简化栈：不走 native-stack，只渲染当前路由。
    页面内部的返回键、底部胶囊都由 App 自己驱动路由，所以除了没有转场动画，
    交互是完整的。等 screens 移植包对齐后把开关关掉即可恢复原生栈。
  */
  if (simple) {
    return (
      <View
        style={[styles.simple, { backgroundColor: theme.color.bg }]}
        testID="simple-stack"
      >
        {renderScene(route)}
      </View>
    );
  }

  return (
    <NavigationContainer
      ref={navigation}
      onReady={() => setReady(true)}
      onStateChange={reportRoute}
    >
      <Stack.Navigator
        screenListeners={{
          transitionStart: () => setTransitioning(true),
          transitionEnd: () => setTransitioning(false),
        }}
        initialRouteName={navigationScreenName(initial)}
        // 鸿蒙扩展：不再由原生页面随键盘缩小，继续交给 App 的统一 inset。
        {...((Platform.OS as string) === 'harmony'
          ? { isPreventKeyboardPopUp: true }
          : {})}
        screenOptions={{
          headerShown: false,
          contentStyle: { backgroundColor: theme.color.bg },
          animation: motionReduced ? 'none' : 'slide_from_right',
          gestureEnabled: gesturesEnabled,
          keyboardHandlingEnabled: true,
        }}
      >
        {names.map(name => (
          <Stack.Screen
            key={name}
            name={name}
            initialParams={
              name === navigationScreenName(initial) ? initial : { name }
            }
            getId={({ params }) => routeIdentity(params as Route)}
            options={({ route: screenRoute }) =>
              name === 'sheet'
                ? {
                    /*
                      底部弹层用原生 sheet（T27）。

                      - presentation formSheet：iOS 是 UISheetPresentationController，
                        Android 是 Material BottomSheetBehaviour，两端的拖动与退场
                        都由系统做，比自绘的 translateY 跟手。
                      - 默认推入方向是横向，与「从下滑上来」不符，所以显式声明滑动方向。
                      - 设备、模型列表按内容高度展开；授权浏览器保留独立的阅读视口。
                    */
                    presentation: 'formSheet' as const,
                    sheetAllowedDetents:
                      sheetKind(screenRoute.params as Route) ===
                      'workspace-preview'
                        ? [1]
                        : sheetKind(screenRoute.params as Route) === 'webauth'
                        ? [0.92]
                        : ('fitToContents' as const),
                    sheetExpandsWhenScrolledToEdge: false,
                    sheetGrabberVisible:
                      sheetKind(screenRoute.params as Route) !==
                      'workspace-download',
                    /*
                      更新提示不能点空白或下滑关掉：下载进度和「安装新版本」
                      都在这个弹层里。iOS 侧 gestureEnabled=false 会同步把
                      modalInPresentation 置真，同时禁掉手势与点外关闭。
                      文件下载弹层允许点空白或下滑关闭，所以这里只拦更新提示。
                    */
                    gestureEnabled:
                      sheetKind(screenRoute.params as Route) !== 'app-update',
                    // UIKit selects the device-appropriate continuous corner radius.
                    // A fixed 18pt radius makes the bottom corners too square on iPhone.
                    sheetCornerRadius: -1,
                    animation: motionReduced
                      ? ('none' as const)
                      : ('slide_from_bottom' as const),
                    contentStyle: {
                      backgroundColor: theme.color.bgSubtle,
                      // UIKit's grabber overlays the content; reserve room below it.
                      paddingTop:
                        Platform.OS === 'ios' ? NATIVE_SHEET_TOP_INSET : 0,
                    },
                  }
                : name === 'tasks'
                ? { animation: 'none', gestureEnabled: false }
                : isSettingsRoute(screenRoute.params as Route) ||
                  isAccountManagementRoute(screenRoute.params as Route)
                ? {
                    presentation: 'card',
                    animation: motionReduced ? 'none' : 'slide_from_right',
                    gestureDirection: 'horizontal',
                    gestureEnabled: gesturesEnabled,
                  }
                : ['projects', 'accounts', 'noDevice'].includes(name)
                ? { animation: motionReduced ? 'none' : 'fade' }
                : {}
            }
          >
            {({ route: screenRoute }) => (
              <SceneEffects transitioning={transitioning}>
                {renderScene(screenRoute.params as Route)}
              </SceneEffects>
            )}
          </Stack.Screen>
        ))}
      </Stack.Navigator>
    </NavigationContainer>
  );
}

const styles = StyleSheet.create({
  /** 简化栈的容器：占满父级，底色跟主题走（否则露出窗口黑底） */
  simple: { flex: 1 },
});

/**
 * 页面是否由独立原生页承载。
 *
 * 这类页面会盖在抽屉之上，点设置时抽屉不必收起；legacy 页面栈仍在
 * 抽屉的位移/缩放层里，必须先收起抽屉再切页。
 */
export function usesSeparateNativePageStack(): boolean {
  return (
    Boolean(harmonyNativeNavigation) ||
    (Platform.OS === 'android' &&
      NativeModules.NativePageTrial?.enabled === true)
  );
}

export function RouteNavigator(
  props: React.ComponentProps<typeof LegacyRouteNavigator>,
) {
  if (harmonyNativeNavigation) return <HarmonyPageNavigator {...props} />;
  return Platform.OS === 'android' &&
    NativeModules.NativePageTrial?.enabled === true ? (
    <AndroidPageNavigator {...props} />
  ) : (
    <LegacyRouteNavigator {...props} />
  );
}
