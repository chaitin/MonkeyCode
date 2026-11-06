/**
 * [INPUT]: 依赖主题 token、Icon、安全区与 auth/login-flow 的登录编排。
 * [OUTPUT]: 首次启动的功能介绍页：品牌区 + 三张卖点卡 + 扫码登录，
 *           以及「确认服务器 → 授权」的进行中与失败状态。
 * [POS]: 首启与未登录且无本地账号时共用的欢迎页；扫码为默认入口，地址登录作为长按后的备用流程。
 *        备用流程仍在本屏完成服务器确认和授权。
 * [PROTOCOL]:
 *   1. 登录编排与登录页共用 `beginServerLogin`，顺序（归一 → 探针 → 授权）
 *      只在那一处定义。两个入口各写一遍必然有一处漏掉探针。
 *   2. 成功才调 `onSignedIn`；失败留在本屏显示原因，地址还在输入框里，
 *      用户改一个字就能重试。
 *   3. 地址留空时退回 `DEFAULT_SERVER_URL`，与登录页的兜底一致。
 */

import React, { useCallback, useEffect, useRef, useState } from 'react';
import {
  ActivityIndicator,
  ScrollView,
  StyleSheet,
  Text,
  TextInput,
  View,
} from 'react-native';
import { HapticPressable } from '../ui/HapticPressable';
import { useSafeAreaInsets } from 'react-native-safe-area-context';

import { auth } from '../auth/session';
import { ScanLoginButton } from '../components/ScanLoginButton';
import type { PairPayload } from '../lib/qr-payload';
import { SettingsScope } from '../ui/settings/controls';
import { useSettingsFooterPadding } from '../ui/settings/SettingsPage';
import { beginServerLogin } from '../auth/login-flow';
import { DEFAULT_SERVER_URL } from '../config';
import { createLogger } from '../lib/log';
import { saveServerUrl } from '../lib/secure-store';
import type { AuthService } from '../services';
import type { AuthSession } from '../types';
import { Icon, type IconName } from '../ui/Icon';
import { type Theme } from '../ui/theme';
import { useStyles, useTheme } from '../ui/ThemeProvider';

const log = createLogger('intro');

export interface IntroScreenProps {
  /** 登录成功；会话交给 App 去接线 */
  onSignedIn(session: AuthSession): void;
  /** 注入服务实例，默认用单例 */
  service?: AuthService;
  onPairing?(payload: PairPayload): void;
  /** 账号入口复用欢迎页时，由账号页继续原有地址登录流程。 */
  onManualLogin?(): void;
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
    title: '危险操作，先问你一句',
    body: '改文件、跑命令之前都会弹出来确认，授权范围你说了算。',
  },
  {
    key: 'remote',
    icon: 'server',
    title: '任务跑在电脑，手机只管看',
    body: '手机连上团队的工作机，长任务在桌面继续跑，进度随时看。',
  },
  {
    key: 'multi',
    icon: 'list',
    title: '一台手机，多个服务器',
    body: '团队机器和公司中继都能登录，随时切换，任务跟着账号走。',
  },
];

export function IntroScreen({
  onSignedIn,
  service = auth,
  onPairing,
  onManualLogin,
}: IntroScreenProps): React.JSX.Element {
  const theme = useTheme();
  const styles = useStyles(makeStyles);
  const insets = useSafeAreaInsets();
  const footerPadding = useSettingsFooterPadding();
  const [server, setServer] = useState(DEFAULT_SERVER_URL);
  const [manualLogin, setManualLogin] = useState(false);
  const [phase, setPhase] = useState<IntroPhase>('idle');
  const [message, setMessage] = useState('');
  /** 卸载后不再写 state：登录是长事务，用户可能中途离开 */
  const mounted = useRef(true);

  useEffect(
    () => () => {
      mounted.current = false;
    },
    [],
  );

  /**
   * 提交：确认服务器 → 授权 → 换票，全在本屏完成。
   *
   * 不再「只收集地址然后跳登录页」：那会让用户在两屏各填一次地址，
   * 而第二屏看起来像第一屏没生效。
   */
  const submit = useCallback(async (): Promise<void> => {
    if (phase !== 'idle') return;
    setMessage('');
    setPhase('probing');
    log.info('欢迎页发起登录', { serverUrl: server });

    const session = await beginServerLogin(service, server, {
      onProbing: () => setPhase('probing'),
      onWaiting: () => setPhase('opening'),
      onError: reason => {
        if (!mounted.current) return;
        setMessage(reason);
        setPhase('idle');
      },
    });

    if (!session || !mounted.current) {
      if (mounted.current) setPhase('idle');
      return;
    }
    await saveServerUrl(session.serverUrl).catch(() => undefined);
    if (!mounted.current) return;
    setPhase('idle');
    onSignedIn(session);
  }, [onSignedIn, phase, server, service]);

  const busy = phase !== 'idle';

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
        {/* 品牌区：字标是这一屏的第一个视觉锚点 */}
        <View style={styles.brand}>
          <Text style={styles.wordmark}>MonkeyAI</Text>
          <Text style={styles.subtitle}>企业级 AI 办公工作台</Text>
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

        {manualLogin ? (
          <>
            {/* 服务器地址：只收集，不校验 */}
            <View style={styles.serverCard}>
              <Text style={styles.label}>服务器地址</Text>
              <View style={styles.inputShell}>
                <Icon name="server" size={16} color={theme.color.textFaint} />
                <TextInput
                  value={server}
                  onChangeText={setServer}
                  autoCapitalize="none"
                  autoCorrect={false}
                  keyboardType="url"
                  placeholder="https://work.chaitin.net"
                  placeholderTextColor={theme.color.textFaint}
                  style={styles.input}
                  testID="intro-server-input"
                  onSubmitEditing={() => {
                    submit().catch(() => undefined);
                  }}
                  returnKeyType="done"
                  editable={!busy}
                />
              </View>
              <Text style={styles.hint}>
                填你所在团队的服务器地址，只填域名也行，会自动补 https。
              </Text>

              {/*
            登录失败的原因就写在输入框下面：地址还在框里，改一个字就能重试。
            跳去另一屏再报错的话，用户得先想清楚自己刚才填的是什么。
          */}
              {message ? (
                <Text style={styles.error} testID="intro-error">
                  {message}
                </Text>
              ) : null}
            </View>

            <HapticPressable
              accessibilityRole="button"
              accessibilityLabel="继续登录"
              accessibilityState={{ disabled: busy }}
              testID="intro-continue"
              disabled={busy}
              onPress={() => {
                submit().catch(() => undefined);
              }}
              style={({ pressed }) => [
                styles.button,
                busy && styles.buttonBusy,
                pressed && styles.pressed,
              ]}
            >
              {phase === 'idle' ? (
                <Text style={styles.buttonText}>继续登录</Text>
              ) : (
                <View style={styles.buttonRow}>
                  <ActivityIndicator
                    size="small"
                    color={theme.color.primaryForeground}
                  />
                  <Text style={styles.buttonText}>
                    {phase === 'probing' ? '正在确认服务器…' : '等待授权…'}
                  </Text>
                </View>
              )}
            </HapticPressable>
          </>
        ) : (
          <View style={styles.loginEntry}>
            <Text style={styles.hint}>
              在电脑端打开手机登录二维码，扫描后确认配对。
            </Text>
            <ScanLoginButton
              testID="intro-scan-login"
              onPairing={onPairing}
              onManualLogin={() => {
                setMessage('');
                if (onManualLogin) onManualLogin();
                else setManualLogin(true);
              }}
            />
          </View>
        )}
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
    serverCard: {
      padding: theme.space.md,
      backgroundColor: theme.color.card,
      borderRadius: theme.radius.card,
    },
    label: {
      ...theme.typography.section,
      color: theme.color.textSecondary,
      marginBottom: theme.space.sm,
    },
    inputShell: {
      flexDirection: 'row',
      alignItems: 'center',
      gap: theme.space.sm,
      height: 48,
      paddingHorizontal: theme.space.gap,
      borderRadius: theme.radius.lg,
      backgroundColor: theme.color.bgPressed,
      borderWidth: theme.hairline,
      borderColor: theme.color.border,
    },
    input: {
      flex: 1,
      padding: 0,
      ...theme.typography.inputSingleLine,
      color: theme.color.text,
    },
    hint: {
      marginTop: theme.space.sm,
      ...theme.typography.description,
      color: theme.color.textMuted,
    },
    button: {
      marginTop: theme.space.gap,
      height: 50,
      borderRadius: theme.radius.lg,
      alignItems: 'center',
      justifyContent: 'center',
      backgroundColor: theme.color.primary,
    },
    buttonBusy: { opacity: 0.72 },
    /** 进行中：转圈 + 文案并排 */
    buttonRow: {
      flexDirection: 'row',
      alignItems: 'center',
      gap: theme.space.sm,
    },
    buttonText: {
      ...theme.typography.label,
      color: theme.color.primaryForeground,
    },
    error: {
      marginTop: theme.space.sm,
      ...theme.typography.description,
      color: theme.color.danger,
    },
    pressed: { opacity: 0.86 },
  });

export default IntroScreen;
