import { useMotionReduced } from './motion';
import React, {
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore,
} from 'react';
import {
  ActivityIndicator,
  Animated,
  DeviceEventEmitter,
  Easing,
  NativeModules,
  Platform,
  Pressable,
  useWindowDimensions,
  View,
  StyleSheet,
} from 'react-native';
import {
  SafeAreaProvider,
  SafeAreaInsetsContext,
} from 'react-native-safe-area-context';
import { useUI } from '../store/ui';
import { ThemeProvider, useTheme } from './ThemeProvider';
import { HeaderEffectsContext } from './header-effects';
import {
  nativePageContent,
  nativePageRevision,
  requestSheetDismiss,
  subscribeNativePage,
} from './native-page-store';
import { harmonyNativeNavigation } from './harmony-native-navigation';
import { ImeOwnerProvider, useKeyboardHeight } from './keyboard';
import { nativePageBottomInset } from './native-page-inset';
import { createLogger } from '../lib/log';
import { SheetHeightContext } from './sheet-height';
import { SheetDismissContext } from './sheet-dismiss';
import { WindowSafeArea } from './window-safe-area';
import { NativeDrawerGestureScope } from './drawer-gesture';
import { t } from '../i18n';

const keyboardLog = createLogger('native-page-keyboard');

/**
 * 弹层上弹时长。
 *
 * 与原生遮罩的淡入（NativeNavigation.ets 的 SHEET_MASK_DURATION）是两条
 * 独立动画：遮罩先淡入，面板随后自己从底部上移。以前面板没有入场动画，
 * 系统又把整个容器一起推上来，看起来就是「遮罩弹起后 sheet 再闪现」。
 */
const SHEET_SLIDE_MS = 260;

function Content({ pageKey }: { pageKey: string }) {
  const subscribe = useCallback(
    (listener: () => void) => subscribeNativePage(pageKey, listener),
    [pageKey],
  );
  const getRevision = useCallback(() => nativePageRevision(pageKey), [pageKey]);
  useSyncExternalStore(subscribe, getRevision);
  const theme = useTheme();
  const ready = useNativePageReady(pageKey);
  const keyboard = useKeyboardHeight();
  // Surface 保持透明，面板底色与圆角由 SheetPanel 绘制。
  const isSheetPage = pageKey.startsWith('sheet:');
  const [pageHeight, setPageHeight] = useState(0);
  const androidLegacyIme =
    Platform.OS === 'android' && Number(Platform.Version) < 30;
  /*
    Android 10 及更早：原生容器拿不到可用的 IME insets，也不会收到 IME 动画，
    由页面自己按 JS 键盘高度让位。鸿蒙同样没有原生 IME 动画，沿用这条路径。
  */
  const jsImePad = useMemo(() => {
    if (isSheetPage) return null;
    const bottom = nativePageBottomInset(
      String(Platform.OS),
      keyboard,
      Number(Platform.Version),
    );
    return bottom > 0 ? { paddingBottom: bottom } : null;
  }, [isSheetPage, keyboard]);
  useEffect(() => {
    if (
      ((Platform.OS as string) === 'harmony' || androidLegacyIme) &&
      !isSheetPage &&
      pageHeight > 0
    ) {
      keyboardLog.info(t('c5.pageKeyboardLayout'), {
        pageKey,
        pageHeight,
        keyboardHeight: keyboard,
        paddingBottom: jsImePad?.paddingBottom ?? 0,
      });
    }
  }, [androidLegacyIme, isSheetPage, jsImePad, pageKey, pageHeight, keyboard]);
  /*
    首帧回执：原生等这一帧才启动入场滑动。
    只等一帧：再长就是在拿响应速度换“绝不见到空白”，用户会先感到点击没反应。
    原生另有 90ms 兜底，收不到也能动。
  */
  useEffect(() => {
    const module = NativeModules.NativePageTrial;
    if (!module?.pagePainted) return undefined;
    const outer = requestAnimationFrame(() => module.pagePainted(pageKey));
    return () => {
      cancelAnimationFrame(outer);
    };
  }, [pageKey]);
  /*
    Android 整页的键盘让位由原生容器负责：它按 IME 动画逐帧让位，并已减去
    页面恒定让出的导航区。声明给贴底元素，避免它们等 keyboardDidShow 之后
    再切一次底部安全区，造成动画结束时回跳。
  */
  const imeOwner =
    !isSheetPage && Platform.OS === 'android' && !androidLegacyIme
      ? 'native'
      : 'root';
  const surface = useMemo(
    () => ({ backgroundColor: isSheetPage ? 'transparent' : theme.color.bg }),
    [isSheetPage, theme.color.bg],
  );
  return (
    <View
      onLayout={event => setPageHeight(event.nativeEvent.layout.height)}
      // 弹层 Surface 透明，露出原生遮罩；点击由 SheetPanel 的透明区域处理。
      style={[
        styles.fill,
        surface,
        jsImePad,
      ]}
    >
      <ImeOwnerProvider value={imeOwner}>
        <HeaderEffectsContext.Provider value={ready}>
          {ready ? (
            isSheetPage ? (
              <SheetPanel
                pageKey={pageKey}
                onDismiss={
                  sheetAllowsBackdropDismiss(pageKey)
                    ? requestSheetDismiss
                    : undefined
                }
              >
                {nativePageContent(pageKey)}
              </SheetPanel>
            ) : (
              nativePageContent(pageKey)
            )
          ) : (
            <View testID="native-chat-loading" style={styles.loading}>
              <ActivityIndicator
                color={theme.color.textMuted}
                accessibilityLabel={t('c5.loadingConversation')}
              />
            </View>
          )}
        </HeaderEffectsContext.Provider>
      </ImeOwnerProvider>
    </View>
  );
}

/**
 * 底部弹层的可见面板。
 *
 * 高度策略：授权页固定铺到上限（内有网页视口，尺寸跳动会让页面重排）；
 * 其余弹层由内容决定，同样以 85% 屏高封顶——短列表贴底收缩，长列表
 * （扫码引导）铺到上限。
 * 以前这个高度写死在原生容器里（92%），短列表下方会空出一大片，
 * 而且原生一旦定死 Surface 高度，Yoga 就拿不到「有界但可收缩」的条件，
 * 量不出内容本身多高。
 *
 * 遮罩不在这里：它是原生宿主里独立的一层，能单独淡入淡出。
 */
export function SheetPanel({
  pageKey,
  onDismiss,
  children,
}: {
  pageKey: string;
  onDismiss?: () => void;
  children: React.ReactNode;
}) {
  const theme = useTheme();
  const { height: screenHeight } = useWindowDimensions();
  const insets = useContext(SafeAreaInsetsContext);
  const [viewportHeight, setViewportHeight] = useState<number | null>(null);
  const topPadding = (insets?.top ?? 0) + 16;
  const availableHeight = Math.max(
    1,
    (viewportHeight ?? screenHeight) - topPadding,
  );
  // pageKey 形如 sheet:model / sheet:device / sheet:webauth（见 native-navigation）
  /*
    自然高度：由内容自己上报（头部 + 列表内容）。

    为什么不能靠 Yoga 量：弹层内容用 ScrollView 装列表，ScrollView 在
    「高度自动」的父级里量不出内容高度，面板会被压成 0.33dp（真机实测）。
    所以由内容算出「头部 + 内容」再报上来。

    拿到之前先用上限占位，避免面板先闪一下 0 高再长出来。
  */
  const [natural, setNatural] = useState<number | null>(null);
  const report = useCallback((height: number) => {
    if (Number.isFinite(height) && height > 0) setNatural(height);
  }, []);
  const maxHeight = Math.min(screenHeight * 0.85, availableHeight);
  const panelHeight = pageKey.endsWith(':workspace-preview')
    ? availableHeight
    : pageKey.endsWith(':webauth')
    ? maxHeight
    : natural === null
    ? maxHeight
    : Math.min(natural, maxHeight);
  /*
    面板上弹。

    起点取首次渲染时的高度并固定下来：面板高度在拿到自然高度后会从上限
    占位改成实际内容高度，如果插值区间跟着变，动画中途会跳一下。
  */
  const motionReduced = useMotionReduced();
  const slide = useRef(new Animated.Value(motionReduced ? 1 : 0)).current;
  const slideFrom = useRef<number | null>(null);
  if (slideFrom.current === null) slideFrom.current = panelHeight;
  const offset = slideFrom.current ?? panelHeight;
  useEffect(() => {
    if (motionReduced) {
      slide.setValue(1);
      return;
    }
    slide.setValue(0);
    Animated.timing(slide, {
      toValue: 1,
      duration: SHEET_SLIDE_MS,
      easing: Easing.out(Easing.cubic),
      useNativeDriver: true,
    }).start();
  }, [motionReduced, slide]);
  const slideStyle = {
    transform: [
      {
        translateY: slide.interpolate({
          inputRange: [0, 1],
          outputRange: [offset, 0],
        }),
      },
    ],
  };
  return (
    <SheetHeightContext.Provider value={report}>
      <SheetDismissContext.Provider value={onDismiss ?? null}>
        <View
          testID="native-sheet-viewport"
          onLayout={event => {
            const height = event.nativeEvent.layout.height;
            if (height > 0) setViewportHeight(height);
          }}
          style={[styles.sheetRoot, { paddingTop: topPadding }]}
        >
          {/*
          面板上方的点击区：点它 = 关闭弹层。

          不用原生遮罩收事件：RN 的 Surface 根视图在原生层就会拦截整屏触摸，
          遮罩那层根本收不到（实测点了没反应）。在 JS 里铺一块透明区域最可靠，
          三端行为也一致。授权页不接 onDismiss，这块就只是普通空白。
        */}
          <Pressable
            testID="native-sheet-scrim"
            accessibilityRole="button"
            accessibilityLabel={t('vx.closeSheet')}
            disabled={!onDismiss}
            onPress={onDismiss}
            style={styles.sheetScrimHit}
          />
          <Animated.View
            testID="native-sheet-panel"
            style={[
              styles.sheetPanel,
              {
                height: panelHeight,
                backgroundColor: theme.color.bgSubtle,
                borderColor: theme.color.border,
                borderTopLeftRadius: theme.radius.xl,
                borderTopRightRadius: theme.radius.xl,
              },
              slideStyle,
            ]}
          >
            {children}
          </Animated.View>
        </View>
      </SheetDismissContext.Provider>
    </SheetHeightContext.Provider>
  );
}

/** 以原生动画完成回执为准，不用猜测动画时长的 JS 定时器。 */
export function useNativePageReady(pageKey: string): boolean {
  const deferred = pageKey.startsWith('chat:');
  const [readyKey, setReadyKey] = useState<string | null>(null);
  useEffect(() => {
    if (!deferred) return;
    let active = true;
    const subscription = DeviceEventEmitter.addListener(
      'MonkeyNativePageReady',
      (key: string) => {
        if (active && key === pageKey) setReadyKey(pageKey);
      },
    );
    // 先订阅再查快照：Surface 启动较慢时，动画回执可能先于 React effect。
    const module = harmonyNativeNavigation ?? NativeModules.NativePageTrial;
    module
      .isPageReady(pageKey)
      .then((ready: boolean) => {
        if (active && ready) setReadyKey(pageKey);
      })
      .catch(() => undefined);
    return () => {
      active = false;
      subscription.remove();
    };
  }, [deferred, pageKey]);
  return !deferred || readyKey === pageKey;
}

/** 页面根不再次启动 AppShell；认证和目录服务在主 Surface 中只有一份。 */
export function sheetAllowsBackdropDismiss(pageKey: string): boolean {
  /*
    授权页误关会让登录一直挂起；更新提示里有下载进度和待确认的安装，
    误触会丢进度。两者只接受右上角关闭。
  */
  return ![':webauth', ':app-update'].some(suffix => pageKey.endsWith(suffix));
}

export function NativePage({ pageKey }: { pageKey: string }) {
  const ui = useUI();
  const motionReduced = useMotionReduced();
  const PageSafeArea = pageKey.startsWith('sheet:')
    ? SafeAreaProvider
    : WindowSafeArea;
  return (
    <PageSafeArea>
      <ThemeProvider
        mode={ui.themeMode}
        accent={ui.accent}
        displayScale={ui.displayScale}
        motionReduced={motionReduced}
      >
        <NativeDrawerGestureScope
          enabled={pageKey === 'tasks' || pageKey.startsWith('chat:')}
        >
          <Content pageKey={pageKey} />
        </NativeDrawerGestureScope>
      </ThemeProvider>
    </PageSafeArea>
  );
}
const styles = StyleSheet.create({
  fill: { flex: 1 },
  loading: { flex: 1, alignItems: 'center', justifyContent: 'center' },
  /*
    弹层根：铺满整屏、内容贴底。
    必须是「有界高度 + justifyContent: flex-end」的组合，面板才能按内容
    量高、同时受 maxHeight 约束——这正是原生定死高度时做不到的那一步。
  */
  sheetRoot: { flex: 1, justifyContent: 'flex-end' },
  /*
    面板：高度 auto（由内容撑开），上沿圆角、下沿直角贴屏幕边。
    overflow hidden 让内容不越过圆角，边框只画上边一档。
  */
  /* 面板上方的透明点击区：吃掉点击并关闭弹层 */
  sheetScrimHit: { flex: 1, width: '100%' },
  sheetPanel: {
    width: '100%',
    flexShrink: 1,
    maxHeight: '100%',
    overflow: 'hidden',
    borderTopWidth: StyleSheet.hairlineWidth,
  },
});
