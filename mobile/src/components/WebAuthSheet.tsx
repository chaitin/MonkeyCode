/**
 * [INPUT]: 依赖 react-native-webview、主题 token、hostKeyOf 与登录回调 URL 常量。
 * [OUTPUT]: 内嵌授权页的内容（原型 14）：标题「登录到 团队名」+ host + 「用系统浏览器登录」+ WebView。
 * [POS]: 原生栈 `sheet` 弹层之一（与模型/设备弹层同一套动画）；不持有凭据，
 *        只在跳回 redirect_uri 时把 URL 交给调用方（auth.handleCallback）去换票。
 * [PROTOCOL]:
 *   1. 回调走 monkeyai-mobile://oauth/callback?code=…&state=…；
 *      WebView 拦到这个 scheme 一定要返回 false，否则会尝试加载自定义协议并报错。
 *   2. **这张表没有底部让位**：它占满 sheet 面板，关闭由系统的下拉/遮罩完成，
 *      所以不取 insets.bottom。取 insets.top 也没有意义——sheet 不在状态栏下沿。
 *   3. 标题写「登录到 <团队名>」而不是固定的「登录服务器」：用户刚在上一屏
 *      填过地址，这里用团队名回报「你连的是哪一家」，比一串 IP 更有确认价值。
 */

import React, { useCallback, useEffect, useRef, useState } from 'react';
import {
  ActivityIndicator,
  Platform,
  StyleSheet,
  Text,
  View,
} from 'react-native';
import { HapticPressable } from '../ui/HapticPressable';
import { SheetCloseButton } from './SheetControls';

import { hostKeyOf } from '../lib/accounts';
import { createLogger } from '../lib/log';
import { OAUTH_REDIRECT_URI } from '../config';
import { registerSheetBackHandler } from '../store/sheets';
import { Icon } from '../ui/Icon';
import { type Theme } from '../ui/theme';
import { useStyles, useTheme } from '../ui/ThemeProvider';
import { t } from '../i18n';

/** 懒加载 WebView：鸿蒙端没有这个原生模块，静态导入会在渲染时直接抛错。 */
type WebViewComponent = React.ComponentType<{
  source: { uri: string };
  style?: unknown;
  ref?: React.Ref<WebViewHandle>;
  onShouldStartLoadWithRequest?: (request: { url: string }) => boolean;
  /** 每次跳转后回报当前页能不能后退，返回键据此决定退页面还是关弹层 */
  onNavigationStateChange?: (state: {
    canGoBack: boolean;
    url: string;
  }) => void;
  onLoadStart?: () => void;
  onLoadEnd?: () => void;
  onError?: () => void;
  javaScriptEnabled?: boolean;
  sharedCookiesEnabled?: boolean;
  setSupportMultipleWindows?: boolean;
  testID?: string;
}>;

/** WebView 实例上用到的那一个方法。 */
export interface WebViewHandle {
  goBack(): void;
}
function loadWebView(): WebViewComponent | null {
  try {
    /*
      必须动态 require：鸿蒙端没有这个原生模块，静态 import 会让整个
      登录页在加载阶段就崩掉，连「用系统浏览器」这条退路都没有。
    */
    const mod: unknown = require('react-native-webview');
    const candidate = (mod as { default?: unknown })?.default ?? mod;
    return candidate as WebViewComponent;
  } catch {
    return null;
  }
}

/**
 * 当前平台能不能把授权页嵌进 App。
 *
 * 鸿蒙的 RNOH 没有 WebView 组件（社区包也没进我们的依赖），
 * 那里继续用系统浏览器，不能因为要嵌就让人登录不了。
 */
export function webAuthSupported(): boolean {
  if (Platform.OS !== 'android' && Platform.OS !== 'ios') return false;
  return loadWebView() !== null;
}

const log = createLogger('web-auth');

/**
 * 这个 URL 是不是 OAuth 回调。
 *
 * 只比前缀，不解析参数：交给 auth.handleCallback 做 state 校验，
 * 界面这层不该擅自判断「这个回调是否有效」。
 */
export function isAuthCallback(url: string): boolean {
  const prefix = OAUTH_REDIRECT_URI.split('?')[0];
  if (!url.startsWith(prefix)) return false;
  /*
    前缀之后必须是结尾、查询串或锚点。
    只比 startsWith 会把 `…/callback-evil` 也当成回调，
    那种地址是页面自己拼的，拦下来就会把授权码丢了。
  */
  const rest = url.slice(prefix.length);
  return rest === '' || rest.startsWith('?') || rest.startsWith('#');
}

/**
 * 返回键落在授权页上时该做什么。
 *
 * 抽成纯函数是为了能测：WebView 在 jest 里加载不出来，
 * 组件级只能测到「不支持内嵌」那条分支。
 *
 * @returns true = 已经后退了一页，弹层不要关；false = 退无可退，交回 App 关弹层。
 */
export function handleWebAuthBack(view: {
  canGoBack: boolean;
  goBack(): void;
}): boolean {
  if (!view.canGoBack) return false;
  view.goBack();
  return true;
}

export interface WebAuthSheetProps {
  /** 授权页地址（authorizeUrl 拼好的完整 URL） */
  url: string;
  /** 正在登录的服务器地址，用于标题下的 host */
  serverUrl: string;
  /** 探针读到的团队名称；空串时标题退回「登录服务器」 */
  teamName: string;
  /** 放弃本次登录 */
  onCancel(): void;
  /** 用户在 WebView 里走完了授权；返回的 URL 交给上层换票 */
  onCallback(url: string): void;
  /** 改用系统浏览器继续同一次登录 */
  onSystemBrowser(): void;
}

export function WebAuthSheet({
  url,
  serverUrl,
  teamName,
  onCancel,
  onCallback,
  onSystemBrowser,
}: WebAuthSheetProps): React.JSX.Element {
  const theme = useTheme();
  const styles = useStyles(makeStyles);
  const [loading, setLoading] = useState(true);
  const [failed, setFailed] = useState(false);
  /** 回调只处理一次：WebView 可能对同一个 URL 触发多次 */
  const handled = useRef(false);
  /** WebView 实例：返回键要调它的 goBack */
  const viewRef = useRef<WebViewHandle | null>(null);
  /**
   * 当前页能不能后退。
   *
   * 用 ref 不用 state：返回键回调里要立刻读到最新值，state 更新是异步的，
   * 读完还是上一页的结论（表现为「连点两次返回只退一页」）。
   */
  const canGoBack = useRef(false);

  const WebView = loadWebView();

  /*
    返回键：先退 WebView 的历史，退无可退才把弹层关掉。

    Android 的硬件返回键走 App 的 BackHandler，WebView 自己不拦。
    不注册这个的话，用户点进「忘记密码」「注册」之类再按返回，
    整个授权页直接消失，得从头再来一遍。
  */
  useEffect(() => {
    return registerSheetBackHandler(() => {
      const view = viewRef.current;
      if (!view) return false;
      return handleWebAuthBack({
        canGoBack: canGoBack.current,
        goBack: () => view.goBack(),
      });
    });
  }, []);

  const shouldStart = useCallback(
    (request: { url: string }): boolean => {
      if (!isAuthCallback(request.url)) return true;
      // 自定义协议 WebView 打不开，必须拦下来自己处理
      if (!handled.current) {
        handled.current = true;
        onCallback(request.url);
      }
      return false;
    },
    [onCallback],
  );

  const host = hostKeyOf(serverUrl) || serverUrl;
  const title = teamName.trim() ? t('c7.loginTo', { team: teamName.trim() }) : t('c2.loginServer');

  return (
    <View style={styles.panel} testID="web-auth-sheet">
      <View style={styles.head}>
        <View style={styles.headText}>
          <Text numberOfLines={1} style={styles.title} testID="web-auth-title">
            {title}
          </Text>
          <Text numberOfLines={1} style={styles.host}>
            {host}
          </Text>
        </View>

        {/* 原型 14 的右上角：实在嵌不进去时给一条退路 */}
        <HapticPressable
          testID="web-auth-system-browser"
          accessibilityRole="button"
          accessibilityLabel={t('c2.useSystemBrowser')}
          onPress={onSystemBrowser}
          style={({ pressed }) => [
            styles.systemButton,
            pressed && styles.pressed,
          ]}
        >
          <Icon
            name="swap"
            size={12}
            color={theme.color.text}
            strokeWidth={1.6}
          />
          <Text style={styles.systemText}>{t('c2.systemBrowser')}</Text>
        </HapticPressable>

        <SheetCloseButton
          testID="web-auth-close"
          accessibilityLabel={t('uiX.closeLogin')}
          onPress={onCancel}
        />
      </View>

      <View style={styles.frame}>
        {WebView ? (
          <WebView
            testID="web-auth-view"
            ref={viewRef}
            source={{ uri: url }}
            style={styles.web}
            onShouldStartLoadWithRequest={shouldStart}
            onNavigationStateChange={state => {
              canGoBack.current = Boolean(state?.canGoBack);
            }}
            onLoadStart={() => {
              setLoading(true);
              setFailed(false);
            }}
            onLoadEnd={() => setLoading(false)}
            onError={() => {
              setLoading(false);
              setFailed(true);
              /*
                iOS 的 WKWebView 对不受信任的证书直接报错，而 RN WebView 没有
                暴露 onReceivedSslError（那是 Android 独有的原生回调），
                所以这里没有任何「放行」的办法。

                私有化部署常用自签证书，用户不可能每次去系统设置装 CA。
                与其让用户看到一个空白页再自己找按钮，不如立刻改用系统浏览器：
                Safari 会弹出「继续访问」，并记住这个站点的证书信任，
                之后的登录流程就正常了。

                Android 不这样做：它的 WebView 设置里能装 CA，
                且嵌入式体验更好，只在用户主动点按钮时才切。
              */
              if (Platform.OS === 'ios') {
                log.info('iOS 内嵌授权页加载失败，直接改用系统浏览器');
                onSystemBrowser();
              }
            }}
            javaScriptEnabled
            // 企业 SSO 常在同一个域里跳转，共享 Cookie 才不会每一步都重新登录
            sharedCookiesEnabled
            // 授权页里的「在新窗口打开」按同窗处理，避免弹窗后回调丢失
            setSupportMultipleWindows={false}
          />
        ) : null}

        {loading && !failed ? (
          <View style={styles.overlay} testID="web-auth-loading">
            <ActivityIndicator color={theme.color.textMuted} />
            <Text style={styles.overlayText}>{t('c2.loadingLoginPage')}</Text>
          </View>
        ) : null}

        {failed || !WebView ? (
          <View style={styles.overlay} testID="web-auth-failed">
            <Text style={styles.failedTitle}>
              {WebView ? t('uiX.loginPageFailed') : t('c2.embeddedUnsupported')}
            </Text>
            <Text style={styles.overlayText}>
              {t('vx.webFallback')}
            </Text>
            <HapticPressable
              testID="web-auth-retry"
              accessibilityRole="button"
              accessibilityLabel={t('c2.useSystemBrowser')}
              onPress={onSystemBrowser}
              style={({ pressed }) => [
                styles.primary,
                pressed && styles.pressed,
              ]}
            >
              <Text style={styles.primaryText}>{t('c2.useSystemBrowser')}</Text>
            </HapticPressable>
          </View>
        ) : null}
      </View>
    </View>
  );
}

const makeStyles = (theme: Theme) =>
  StyleSheet.create({
    /** 面板由原生 sheet 承载：占满内容区，外边距交给系统 */
    panel: { flex: 1 },

    head: {
      flexDirection: 'row',
      alignItems: 'center',
      gap: theme.space.sm,
      /*
        上下留白要一样。

        顶部这份是给系统拖拽条让位的：formSheet 的 grabber 浮在内容上、
        不占流式高度，不留白时「登录到 X」会被它压住（真机截图复现）。
        但只加顶部会让标题块上下不对称，看起来像偏上了，
        所以底部也取同一个值。
      */
      paddingTop: theme.space.lg,
      paddingHorizontal: theme.space.md + 4,
      paddingBottom: theme.space.lg,
    },
    headText: { flex: 1, minWidth: 0 },
    title: {
      ...theme.typography.title,
      color: theme.color.text,
    },
    host: {
      marginTop: 2,
      ...theme.typography.codeCaption,
      color: theme.color.textMuted,
    },
    systemButton: {
      flexDirection: 'row',
      alignItems: 'center',
      gap: 5,
      height: 30,
      paddingHorizontal: theme.space.gap,
      borderRadius: theme.radius.pill,
      borderWidth: theme.hairline,
      borderColor: theme.color.border,
      backgroundColor: theme.color.bgSubtle,
    },
    systemText: {
      ...theme.typography.caption,
      color: theme.color.text,
    },
    /** 授权页是个圆角框，与原型 14 的窗口一致 */
    frame: {
      flex: 1,
      marginHorizontal: theme.space.gap + 2,
      marginBottom: theme.space.gap,
      borderRadius: theme.radius.card,
      backgroundColor: theme.color.bgSubtle,
      borderWidth: theme.hairline,
      borderColor: theme.color.border,
      overflow: 'hidden',
    },
    web: { flex: 1, backgroundColor: theme.color.bgSubtle },

    overlay: {
      ...StyleSheet.absoluteFillObject,
      alignItems: 'center',
      justifyContent: 'center',
      gap: theme.space.sm,
      paddingHorizontal: theme.space.lg,
      backgroundColor: theme.color.bgSubtle,
    },
    overlayText: {
      ...theme.typography.description,
      color: theme.color.textMuted,
      textAlign: 'center',
    },
    failedTitle: {
      ...theme.typography.listTitle,
      color: theme.color.text,
    },
    primary: {
      marginTop: theme.space.sm,
      height: 40,
      paddingHorizontal: theme.space.lg,
      borderRadius: theme.radius.md,
      alignItems: 'center',
      justifyContent: 'center',
      backgroundColor: theme.color.primary,
    },
    primaryText: {
      ...theme.typography.label,
      color: theme.color.primaryForeground,
    },
    pressed: { opacity: 0.7 },
  });

export default WebAuthSheet;
