/**
 * [INPUT]: Shared login orchestration, native server sheet, theme and safe areas.
 * [OUTPUT]: The single welcome screen for first launch and an empty local account list.
 * [POS]: Scan is the default; a long press always opens the shared server-address sheet.
 * [PROTOCOL]: Address normalization, branding and authorization remain in beginServerLogin.
 */

import React, { useCallback, useEffect, useRef, useState } from 'react';
import { ScrollView, StyleSheet, Text, View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';

import { auth } from '../auth/session';
import { ScanLoginButton } from '../components/ScanLoginButton';
import { AuthWaitCard } from '../components/AuthWaitCard';
import { openSheet } from '../store/sheets';
import { ResourceLoading } from '../ui/settings/ResourceLoading';
import type { PairPayload } from '../lib/qr-payload';
import { SettingsScope } from '../ui/settings/controls';
import { useSettingsFooterPadding } from '../ui/settings/SettingsPage';
import { beginServerLogin } from '../auth/login-flow';
import { createLogger } from '../lib/log';
import { saveServerUrl } from '../lib/secure-store';
import type { AuthService } from '../services';
import type { AuthSession } from '../types';
import { Icon, type IconName } from '../ui/Icon';
import { type Theme } from '../ui/theme';
import { useStyles, useTheme } from '../ui/ThemeProvider';
import { t } from '../i18n';
import { OEM } from '../oem';
import { welcomeAppName } from '../lib/app-name';

const log = createLogger('intro');

export interface IntroScreenProps {
  /** 登录成功；会话交给 App 去接线 */
  onSignedIn(session: AuthSession): void;
  /** 注入服务实例，默认用单例 */
  service?: AuthService;
  onPairing?(payload: PairPayload): void;
  /** 「扫码指南」关闭后重新拉起扫码：Android 整页重建，交给 App 递增 autoScan。 */
  onRescan?(): void;
  /** 递增标记：配对失败返回本屏时直接拉起扫码。 */
  autoScan?: number;
}

/** 本屏的登录阶段：只有这三档够用，细分状态交给 login-flow。 */
type IntroPhase = 'idle' | 'probing' | 'opening';

/** 一张卖点卡的数据：图标、标题、一句说明。 */
interface Feature {
  key: string;
  icon: IconName;
  title: string;
  body: string;
}

/**
 * 三张卖点卡。
 *
 * 顺序按「先建立信任、再讲远程、最后讲多服务器」排：
 * 用户第一次打开时最担心的是权限，把「危险操作先确认」放第一张。
 */
const FEATURES: Feature[] = [
  {
    key: 'confirm',
    icon: 'check',
    title: t('intro.confirmDanger'),
    body: t('intro.confirmDangerHint'),
  },
  {
    key: 'remote',
    icon: 'server',
    title: t('intro.tasksOnDesktop'),
    body: t('intro.tasksOnDesktopHint'),
  },
  {
    key: 'multi',
    icon: 'list',
    title: t('intro.multiServer'),
    body: t('intro.multiServerHint'),
  },
];

export function IntroScreen({
  onSignedIn,
  service = auth,
  onPairing,
  onRescan,
  autoScan,
}: IntroScreenProps): React.JSX.Element {
  const theme = useTheme();
  const styles = useStyles(makeStyles);
  const insets = useSafeAreaInsets();
  const footerPadding = useSettingsFooterPadding();
  const [server, setServer] = useState(OEM?.serverUrl ?? '');
  const [phase, setPhase] = useState<IntroPhase>('idle');
  const [message, setMessage] = useState('');
  /** 卸载后不再写 state：登录是长事务，用户可能中途离开 */
  const mounted = useRef(true);
  /*
    回调要经 ref 拿最新一份，且不能因本屏卸载而跳过。

    登录成功时 auth.signIn 会先 setSession，App 因此换掉 RouteNavigator 的 key
    （signed-out → 账号），整棵原生栈重建，本屏随之卸载。若在卸载后只 return，
    onSignedIn 永远不会执行：凭据已落盘但界面停在欢迎页，重启才进主页面。
    配对页出于同一原因也走 callbacks.current（见 PairingScreen）。
  */
  const callbacks = useRef({ onSignedIn });
  callbacks.current = { onSignedIn };

  useEffect(() => {
    mounted.current = true;
    service
      .lastServerUrl?.()
      .then(saved => {
        if (saved && mounted.current) setServer(saved);
      })
      .catch(() => undefined);
    return () => {
      mounted.current = false;
    };
  }, [service]);

  /**
   * 提交：确认服务器 → 授权 → 换票，全在本屏完成。
   *
   * 不再「只收集地址然后跳登录页」：那会让用户在两屏各填一次地址，
   * 而第二屏看起来像第一屏没生效。
   */
  const submit = useCallback(
    async (address: string): Promise<void> => {
      if (phase !== 'idle') return;
      setMessage('');
      setServer(address);
      setPhase('probing');
      log.info('欢迎页发起登录', { serverUrl: address });

      const session = await beginServerLogin(service, address, {
        onProbing: () => setPhase('probing'),
        onWaiting: () => setPhase('opening'),
        onError: reason => {
          if (!mounted.current) return;
          setMessage(reason);
          setPhase('idle');
        },
      });

      if (!session) {
        if (mounted.current) setPhase('idle');
        return;
      }
      await saveServerUrl(session.serverUrl).catch(() => undefined);
      if (mounted.current) setPhase('idle');
      callbacks.current.onSignedIn(session);
    },
    // onSignedIn 经 callbacks.current 读取，不参与依赖：换回调不该重建提交函数。
    [phase, service],
  );

  const busy = phase !== 'idle';
  const openAddressSheet = useCallback(() => {
    if (busy) return;
    setMessage('');
    openSheet({
      kind: 'server',
      serverUrl: server,
      onSubmit: address => {
        submit(address).catch(() => undefined);
      },
    });
  }, [busy, server, submit]);

  return (
    <SettingsScope style={styles.screen}>
      <ScrollView
        style={styles.scroll}
        contentContainerStyle={[
          styles.content,
          {
            paddingTop: insets.top + theme.space.lg,
            paddingBottom: footerPadding,
          },
        ]}
        keyboardShouldPersistTaps="handled"
        showsVerticalScrollIndicator={false}
      >
        {/* 品牌区：字标是这一屏的第一个视觉锚点。名字跟随界面语言，
            中文显示「百智办公」，其余语言沿用 MonkeyAI（与 lib/app-name.ts 一致）。 */}
        <View style={styles.brand}>
          <Text style={styles.wordmark}>{welcomeAppName()}</Text>
          <Text style={styles.subtitle}>{t('intro.tagline')}</Text>
        </View>

        {/* 三张卖点卡：图标 + 标题 + 一句说明 */}
        <View style={styles.features}>
          {FEATURES.map(feature => (
            <View
              key={feature.key}
              style={styles.featureCard}
              testID={`intro-feature-${feature.key}`}
            >
              <View style={styles.featureIcon}>
                <Icon
                  name={feature.icon}
                  size={18}
                  color={theme.color.textSecondary}
                />
              </View>
              <View style={styles.featureBody}>
                <Text style={styles.featureTitle}>{feature.title}</Text>
                <Text style={styles.featureText}>{feature.body}</Text>
              </View>
            </View>
          ))}
        </View>

        <View style={styles.spacer} />

        <View style={styles.loginEntry}>
          {message ? (
            <Text
              accessibilityRole="alert"
              style={styles.error}
              testID="intro-error"
            >
              {message}
            </Text>
          ) : null}
          {phase === 'opening' ? (
            <AuthWaitCard
              serverUrl={server}
              onCancel={() => setPhase('idle')}
            />
          ) : null}
          {phase === 'probing' ? (
            <View style={styles.progress}>
              <ResourceLoading small />
              <Text style={styles.hint}>{t('intro.checkingServer')}</Text>
            </View>
          ) : null}
          <Text style={styles.hint}>
            {t('vx.qrScanHint')}
          </Text>
          <ScanLoginButton
            testID="intro-scan-login"
            onPairing={onPairing}
            onManualLogin={OEM?.allowCustomUrl ? undefined : openAddressSheet}
            onRescan={onRescan}
            autoScan={autoScan}
            disabled={busy}
          />
        </View>
      </ScrollView>
    </SettingsScope>
  );
}

const makeStyles = (theme: Theme) =>
  StyleSheet.create({
    screen: { flex: 1, backgroundColor: theme.color.bg },
    scroll: { flex: 1 },
    content: {
      flexGrow: 1,
      paddingHorizontal: theme.space.md,
    },
    brand: {
      paddingHorizontal: theme.space.xs,
    },
    wordmark: {
      ...theme.typography.display,
      color: theme.color.text,
    },
    subtitle: {
      marginTop: theme.space.xxs,
      ...theme.typography.description,
      color: theme.color.textMuted,
    },
    features: {
      marginTop: theme.space.lg,
      gap: theme.space.gap,
    },
    featureCard: {
      flexDirection: 'row',
      alignItems: 'flex-start',
      gap: theme.space.gap,
      padding: theme.space.md,
      backgroundColor: theme.color.card,
      borderRadius: theme.radius.card,
    },
    featureIcon: {
      width: 36,
      height: 36,
      borderRadius: theme.radius.md,
      alignItems: 'center',
      justifyContent: 'center',
      backgroundColor: theme.color.selected,
      flexShrink: 0,
    },
    featureBody: { flex: 1 },
    featureTitle: {
      ...theme.typography.listTitle,
      color: theme.color.text,
    },
    featureText: {
      marginTop: theme.space.xxs,
      ...theme.typography.description,
      color: theme.color.textMuted,
    },
    /** 内容不够一屏时把地址卡和按钮压到底部，够长时自然滚动 */
    spacer: { flexGrow: 1, minHeight: theme.space.xl },
    loginEntry: { gap: theme.space.md },
    progress: {
      flexDirection: 'row',
      alignItems: 'center',
      gap: theme.space.sm,
    },
    hint: {
      marginTop: theme.space.sm,
      ...theme.typography.description,
      color: theme.color.textMuted,
    },
    error: {
      marginTop: theme.space.sm,
      ...theme.typography.description,
      color: theme.color.danger,
    },
  });

export default IntroScreen;
