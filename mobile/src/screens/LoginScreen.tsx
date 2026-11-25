/**
 * [INPUT]: 依赖登录服务、主题 token、账号分组与共用服务器 sheet。
 * [OUTPUT]: 登录与账号管理共用选择账号布局；无账号的未登录扫码入口复用 IntroScreen。
 * [POS]: 登录与账号切换的唯一入口；布局对齐原型 2a2a53d7（选择账号）与 a69385a4（等待授权）。
 * [PROTOCOL]: 服务地址校验见 docs/IMPLEMENTATION-PLAN.md 第 13.3 节；本文件只改渲染，不改登录逻辑。
 */

import React, { useCallback, useEffect, useRef, useState } from 'react';
import {
  ActivityIndicator,
  Alert,
  Animated,
  AppState,
  ScrollView,
  StyleSheet,
  Text,
  View,
} from 'react-native';
import { HapticPressable } from '../ui/HapticPressable';
import { SettingsScope } from '../ui/settings/controls';
import { IntroScreen } from './IntroScreen';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { useSettingsFooterPadding } from '../ui/settings/SettingsPage';

import { openSheet } from '../store/sheets';
import { Avatar } from '../components/Avatar';
import { auth } from '../auth/session';
import { ScanLoginButton } from '../components/ScanLoginButton';
import { OEM } from '../oem';
import { allowsLoginServer } from '../auth/login-server-policy';
import type { PairPayload } from '../lib/qr-payload';
import {
  beginServerLogin,
  brandingMessage,
  loginErrorMessage,
  normalizeServerInput,
} from '../auth/login-flow';
import { useAccountGroups } from '../store/account-groups';
import { createLogger, describeError } from '../lib/log';
import { saveServerUrl } from '../lib/secure-store';
import type { AccountHealth, AccountSummary, AuthService } from '../services';
import type { AuthSession } from '../types';
import { type Theme } from '../ui/theme';
import { useMotionReduced } from '../ui/motion';
import { useStyles, useTheme } from '../ui/ThemeProvider';
import { ENTRANCE, ENTRANCE_EASING } from './login-animation';
import { t } from '../i18n';

const log = createLogger('login-screen');

export interface LoginScreenProps {
  /** 登录成功或切换账号成功 */
  onSignedIn?: (session: AuthSession) => void;
  /** 切换已保存且仍登录的账号；重新登录仍走 onSignedIn。 */
  onSwitched?: (session: AuthSession) => void;
  /** 注入服务实例，默认用单例 */
  service?: AuthService;
  /**
   * 从用户切换菜单进入独立账号管理时传 true。
   *
   * 与未登录时的「选择账号」共用布局、标题与登录流程；
   * 只在点当前登录账号时返回原对话；页面不提供返回按钮。
   */
  managing?: boolean;
  /** managing 模式下点当前登录账号 */
  onBack?: () => void;
  onPairing?(payload: PairPayload): void;
  /** 「扫码指南」关闭后重新拉起扫码：Android 整页重建，交给 App 递增 autoScan。 */
  onRescan?(): void;
  /** 递增标记：配对失败返回本屏时直接拉起扫码。 */
  autoScan?: number;
}

type LoginPhase =
  | 'idle'
  | 'probing'
  | 'opening_browser'
  | 'exchanging'
  | 'error';

/*
  地址归一与探针文案都在 src/auth/login-flow，与欢迎页共用一份。
  这里再导出一次，保持老的引用路径可用（测试与调用方都从本文件取）。
*/
export { brandingMessage, normalizeServerInput };

/** 一行账号：首字头像 + 名字 + 邮箱 + 当前/状态标记 + 删除。 */
function AccountRow({
  account,
  pending,
  disabled,
  divider,
  health,
  onPress,
  onRemove,
  onCurrent,
}: {
  account: AccountSummary;
  pending: boolean;
  disabled: boolean;
  /** 组内第一行不加分隔线 */
  divider: boolean;
  health?: AccountHealth;
  onPress(): void;
  onRemove(): void;
  /** 当前账号被点时的动作；不传则当前账号不可点 */
  onCurrent?(): void;
}): React.JSX.Element {
  const theme = useTheme();
  const styles = useStyles(makeStyles);
  // 只有仍登录的当前账号才是返回入口；已退出的当前账号必须能重新登录。
  const activeCurrent = account.isCurrent && account.loggedIn;
  const currentTappable = activeCurrent && onCurrent !== undefined;
  const inactive = (!currentTappable && activeCurrent) || pending || disabled;

  return (
    <View style={[styles.row, divider && styles.rowDivider]}>
      <HapticPressable
        accessibilityRole="button"
        accessibilityLabel={
          activeCurrent
            ? currentTappable
              ? t('login.currentLeave', { name: account.userName })
              : t('login.current', { name: account.userName })
            : account.loggedIn
            ? t('login.switchTo', { name: account.userName })
            : t('login.relogin', { name: account.userName })
        }
        accessibilityState={{ disabled: inactive }}
        testID={`account-row-${account.accountKey}`}
        disabled={inactive}
        onPress={currentTappable ? onCurrent : onPress}
        style={({ pressed }) => [styles.rowMain, pressed && styles.pressed]}
      >
        <Avatar
          userName={account.userName}
          avatarUrl={account.avatarUrl}
          size={34}
          highlighted={account.isCurrent}
        />

        <View style={styles.rowBody}>
          <View style={styles.nameLine}>
            <Text numberOfLines={1} style={styles.name}>
              {account.userName}
            </Text>
            {account.isCurrent ? (
              <Text style={styles.badgeCurrent}>{t('login.currentBadge')}</Text>
            ) : null}
            {!account.loggedIn ? (
              <Text style={styles.badgeSignedOut}>{t('login.signedOut')}</Text>
            ) : health === 'expired' ? (
              <Text
                style={styles.badgeExpired}
                testID={`account-expired-${account.accountKey}`}
              >
                {t('vx.loginExpired')}
              </Text>
            ) : null}
          </View>
          {account.userEmail ? (
            <Text numberOfLines={1} style={styles.meta}>
              {account.userEmail}
            </Text>
          ) : null}
        </View>

        {pending ? (
          <ActivityIndicator size="small" color={theme.color.textMuted} />
        ) : null}
      </HapticPressable>

      <HapticPressable
        accessibilityRole="button"
        accessibilityLabel={t('login.remove', { name: account.userName })}
        testID={`account-remove-${account.accountKey}`}
        onPress={onRemove}
        hitSlop={8}
        style={({ pressed }) => [styles.remove, pressed && styles.pressed]}
      >
        <Text style={styles.removeText}>{t('common.delete')}</Text>
      </HapticPressable>
    </View>
  );
}

export function LoginScreen({
  onSignedIn,
  onSwitched,
  service = auth,
  managing = false,
  onBack,
  onPairing,
  onRescan,
  autoScan,
}: LoginScreenProps): React.JSX.Element {
  const motionReduced = useMotionReduced();
  const theme = useTheme();
  const styles = useStyles(makeStyles);
  const [phase, setPhase] = useState<LoginPhase>('idle');
  const [accounts, setAccounts] = useState<AccountSummary[]>([]);
  const [serverUrl, setServerUrl] = useState(OEM?.serverUrl ?? '');
  const [draft, setDraft] = useState(OEM?.serverUrl ?? '');
  const [message, setMessage] = useState('');
  const [pendingKey, setPendingKey] = useState<string | null>(null);
  /**
   * 各账号的登录有效性。
   *
   * 列表先用本地信息渲染（快），再并发探测真实有效性。
   * 探测只补标注，不阻塞任何交互；迟到的结果按 accountKey 合并，
   * 期间用户已经切换账号也不影响。
   */
  const [health, setHealth] = useState<Record<string, AccountHealth>>({});
  /**
   * 账号列表是否拉过一次。
   *
   * 首帧 accounts 一定是空数组，直接用它判断「有没有账号」会先闪一下
   * 新用户界面再跳到账号列表。等这一位变 true 再决定初始场景。
   */
  const [accountsLoaded, setAccountsLoaded] = useState(false);
  // 用于丢弃「用户已经离开登录页之后才回来」的结果
  const mounted = useRef(true);

  const refreshAccounts = useCallback(async () => {
    const list = await service.listAccounts().catch(error => {
      log.warn('read accounts failed', describeError(error));
      return [] as AccountSummary[];
    });
    if (!mounted.current) return;
    setAccounts(list.filter(a => allowsLoginServer(a.serverUrl)));
    setAccountsLoaded(true);
  }, [service]);

  /**
   * 并发探测所有账号，把结果逐个并入 health。
   *
   * 依赖 accounts 的内容而不是引用：refreshAccounts 每次都返回新数组，
   * 用引用当依赖会无限重探。这里用排好序的 accountKey 列表当指纹。
   */
  const accountFingerprint = accounts
    .map(account => account.accountKey)
    .join(',');
  useEffect(() => {
    if (!accountFingerprint) return;
    const keys = accountFingerprint.split(',');
    let cancelled = false;

    for (const key of keys) {
      service
        .probeAccount(key)
        .then(result => {
          if (cancelled || !mounted.current) return;
          // unreachable 不落库：它既不是有效也不是失效，留给下次再探
          if (result === 'unreachable') return;
          setHealth(prev =>
            prev[key] === result ? prev : { ...prev, [key]: result },
          );
        })
        .catch(() => undefined);
    }

    return () => {
      cancelled = true;
    };
  }, [accountFingerprint, service]);

  useEffect(() => {
    mounted.current = true;
    // 首次进入：回填上次的服务地址，并拉一次账号列表
    (async () => {
      const [stored] = await Promise.all([
        service.lastServerUrl().catch(() => null),
        refreshAccounts(),
      ]);
      if (!mounted.current) return;
      if (stored && allowsLoginServer(stored)) {
        setServerUrl(stored);
        setDraft(stored);
      }
    })().catch(() => undefined);
    return () => {
      mounted.current = false;
    };
  }, [refreshAccounts, service]);

  /**
   * 浏览器授权完成会把 App 拉回前台。
   * 趁这个时机把状态从「等浏览器」推进到「正在登录」，
   * 否则换票那一两秒界面还停在「请在浏览器中完成授权」。
   */
  useEffect(() => {
    const subscription = AppState.addEventListener('change', next => {
      log.info('AppState changed', { next });
      if (next === 'active') {
        setPhase(prev => (prev === 'opening_browser' ? 'exchanging' : prev));
      }
    });
    return () => subscription.remove();
  }, []);

  /**
   * 开始一次登录。
   *
   * @param override 显式地址；点「已退出」的账号时用它原来的服务器，
   *                 不能依赖 setServerUrl 之后马上读到新 state（闭包是旧值）。
   */
  const start = useCallback(
    async (override?: string) => {
      const target = normalizeServerInput(override ?? serverUrl);
      if (!target) {
        setMessage(t('login.invalidServer'));
        return;
      }
      log.info('tap login', { serverUrl: target });
      setMessage('');
      /*
        编排交给 beginServerLogin（与欢迎页共用一份）：
        地址归一 → 品牌探针 → 授权 → 换票。顺序在那边有说明，
        核心是「先确认服务器再开浏览器」。
      */
      const session = await beginServerLogin(service, target, {
        onProbing: () => setPhase('probing'),
        onWaiting: () => setPhase('opening_browser'),
        onError: reason => {
          if (!mounted.current) return;
          setMessage(reason);
          setPhase('error');
        },
      });
      if (!session || !mounted.current) return;
      await saveServerUrl(session.serverUrl).catch(() => undefined);
      setPhase('idle');
      onSignedIn?.(session);
    },
    [onSignedIn, serverUrl, service],
  );

  /** 点已有账号：凭据还在就切过去，不在就走一次完整登录。 */
  const pick = useCallback(
    async (account: AccountSummary) => {
      if (account.isCurrent && account.loggedIn) return;
      log.info('choose existing account', {
        accountKey: account.accountKey,
        loggedIn: account.loggedIn,
      });
      setMessage('');

      if (account.loggedIn) {
        setPendingKey(account.accountKey);
        try {
          const session = await service.switchTo(account.accountKey);
          if (!mounted.current) return;
          if (!session) {
            setMessage(t('login.sessionExpired'));
            setServerUrl(account.serverUrl);
            setDraft(account.serverUrl);
            return;
          }
          (onSwitched ?? onSignedIn)?.(session);
        } catch (error) {
          if (!mounted.current) return;
          setMessage(loginErrorMessage(error));
        } finally {
          if (mounted.current) setPendingKey(null);
        }
        return;
      }

      // 已退出的账号：用它原来的服务器地址重新走一遍浏览器登录。
      // 显式传地址，不依赖刚 set 的 state（闭包里还是旧值）。
      setServerUrl(account.serverUrl);
      setDraft(account.serverUrl);
      setPhase('idle');
      if (OEM?.allowCustomUrl) setMessage(t('vx.qrScanHint'));
      else await start(account.serverUrl);
    },
    [onSignedIn, onSwitched, service, start],
  );

  const remove = useCallback(
    (account: AccountSummary) => {
      const doRemove = () => {
        service
          .removeAccount(account.accountKey)
          .then(refreshAccounts)
          .catch(error => {
            log.warn('remove account failed', describeError(error));
            setMessage(t('login.removeFailed'));
          });
      };
      Alert.alert(
        t('login.removeTitle'),
        t('login.removeConfirm', { name: account.userName }),
        [
          { text: t('common.cancel'), style: 'cancel' },
          { text: t('login.removeAction'), style: 'destructive', onPress: doRemove },
        ],
      );
    },
    [refreshAccounts, service],
  );

  // 全屏出血：自己算安全区，顶部标题贴着状态栏下沿。
  const insets = useSafeAreaInsets();
  // 根容器只让键盘；账号页底部的「添加服务器」自己让出系统导航区。
  const footerPadding = useSettingsFooterPadding();

  const groups = useAccountGroups(accounts, accountsLoaded, {
    alwaysShowHost: true,
  });
  const hasAccounts = groups.length > 0;

  // ---- 入场动画 ----
  // 内容整体从下方浮上来；标题与卡片用同一条动画，避免两段节奏错位。
  const formIn = useRef(new Animated.Value(0)).current;

  useEffect(() => {
    if (motionReduced) {
      formIn.setValue(1);
      return;
    }
    const form = Animated.timing(formIn, {
      toValue: 1,
      duration: ENTRANCE.formMs,
      delay: ENTRANCE.formDelayMs,
      easing: ENTRANCE_EASING,
      useNativeDriver: true,
    });
    form.start();
    return () => form.stop();
  }, [formIn, motionReduced]);

  const formStyle = {
    opacity: formIn,
    transform: [
      {
        translateY: formIn.interpolate({
          inputRange: [0, 1],
          outputRange: [ENTRANCE.formOffset, 0],
        }),
      },
    ],
  };

  // probing 也算忙：探针在跑时不能让用户再点一次
  const busy =
    phase === 'probing' ||
    phase === 'opening_browser' ||
    phase === 'exchanging';

  /** 校验当前输入并发起登录。各处按钮共用，避免判断分叉。 */
  const submitAddress = useCallback(
    (address: string) => {
      const normalized = normalizeServerInput(address);
      if (!normalized) {
        setMessage(t('login.invalidServer'));
        return;
      }
      setMessage('');
      setServerUrl(normalized);
      setDraft(normalized);
      start(normalized).catch(() => undefined);
    },
    [start],
  );
  /**
   * 登录错误留在账号列表，服务器输入只在 sheet 中出现。
   *
   * 弹窗在点继续登录时就收起了，所以失败信息落在主页面上：
   * 用户从授权页回来看到的是账号列表加一句原因，而不是又弹回表单。
   */
  const feedback = message ? (
    <Text style={styles.error} testID="login-error">
      {message}
    </Text>
  ) : null;

  /** Every address entry uses the shared native server sheet. */
  const openAdd = useCallback(() => {
    if (busy) return;
    setMessage('');
    openSheet({ kind: 'server', serverUrl: draft, onSubmit: submitAddress });
  }, [busy, draft, submitAddress]);

  /** 账号列表固定标题与说明；无账号时完整复用 IntroScreen。 */
  const header = (
    <View style={styles.header}>
      <View style={styles.headingRow}>
        <Text style={styles.title}>{t('login.chooseAccount')}</Text>
      </View>
      <Text style={styles.lede}>
        {t('vx.multiServerHint')}
      </Text>
    </View>
  );

  // 等本地账号读取完成再决定入口，避免先闪出另一套扫码页面。
  if (!accountsLoaded) {
    return (
      <SettingsScope style={styles.screen}>
        <View style={styles.loading}>
          <ActivityIndicator
            accessibilityLabel={t('login.readingAccounts')}
          />
        </View>
      </SettingsScope>
    );
  }

  if (!hasAccounts) {
    return (
      <IntroScreen
        service={service}
        onSignedIn={session => onSignedIn?.(session)}
        onPairing={onPairing}
        onRescan={onRescan}
        autoScan={autoScan}
      />
    );
  }

  return (
    <SettingsScope style={styles.screen}>
      <ScrollView
        style={styles.scroll}
        contentContainerStyle={[
          styles.content,
          {
            paddingTop: insets.top + theme.space.lg,
            paddingBottom: theme.space.xl,
          },
        ]}
        keyboardShouldPersistTaps="handled"
        showsVerticalScrollIndicator={false}
      >
        <Animated.View style={formStyle}>
          {header}

          {/* 按服务器分组，组头展示团队名与 host，卡片只装账号。 */}
          <View style={styles.groups}>
            {groups.map(group => {
              // 组内全部有效才亮绿灯；有已退出/失效的账号就用警示色
              const healthy = group.accounts.every(
                account =>
                  account.loggedIn && health[account.accountKey] !== 'expired',
              );
              return (
                <View key={group.host}>
                  <View style={styles.groupHead}>
                    <View
                      style={[
                        styles.groupDot,
                        healthy ? styles.groupDotOnline : styles.groupDotWarn,
                      ]}
                    />
                    <Text numberOfLines={1} style={styles.groupHost}>
                      {group.label}
                    </Text>
                    <Text style={styles.groupCount}>
                      {t('vx.accountCount', { count: group.accounts.length })}
                    </Text>
                  </View>

                  <View style={styles.accountCard}>
                    {group.accounts.map((account, index) => (
                      <AccountRow
                        key={account.accountKey}
                        account={account}
                        pending={pendingKey === account.accountKey}
                        disabled={busy || pendingKey !== null}
                        divider={index > 0}
                        health={health[account.accountKey]}
                        onPress={() => {
                          pick(account).catch(() => undefined);
                        }}
                        onRemove={() => remove(account)}
                        // 点当前账号也可以回到进入前的对话。
                        onCurrent={managing ? onBack : undefined}
                      />
                    ))}
                  </View>
                </View>
              );
            })}
          </View>

          {feedback}
        </Animated.View>
      </ScrollView>

      {/*
        扫码登录固定在页面底部。
        放在滚动内容里时它会跟着账号数量往下走：账号一多就滚出屏幕，
        用户得先滑到底才能找到「再加一台」的入口。
      */}
      <View
        style={[
          styles.footer,
          // 系统导航区由这一层让出，根容器只让键盘
          { paddingBottom: footerPadding },
        ]}
      >
        <ScanLoginButton
          testID="login-server-display"
          onPairing={onPairing}
          onManualLogin={OEM?.allowCustomUrl ? undefined : openAdd}
          onRescan={onRescan}
          autoScan={autoScan}
          disabled={busy}
        />
      </View>
    </SettingsScope>
  );
}

const makeStyles = (theme: Theme) =>
  StyleSheet.create({
    headingRow: {
      flexDirection: 'row',
      alignItems: 'center',
      gap: theme.space.sm,
    },
    loading: { flex: 1, alignItems: 'center', justifyContent: 'center' },
    screen: { flex: 1, backgroundColor: theme.color.bg },
    scroll: { flex: 1 },
    content: {
      flexGrow: 1,
      paddingHorizontal: theme.space.md,
    },
    header: { paddingHorizontal: theme.space.xxs },
    title: {
      ...theme.typography.display,
      color: theme.color.text,
    },
    lede: {
      marginTop: theme.space.sm - 1,
      ...theme.typography.description,
      color: theme.color.textSecondary,
    },
    groups: {
      marginTop: theme.space.lg,
      gap: theme.space.lg,
    },
    groupHead: {
      flexDirection: 'row',
      alignItems: 'center',
      gap: theme.space.sm,
      paddingHorizontal: theme.space.xxs,
      paddingBottom: theme.space.sm,
    },
    groupDot: {
      width: 6,
      height: 6,
      borderRadius: theme.radius.pill,
      flexShrink: 0,
    },
    groupDotOnline: { backgroundColor: theme.color.online },
    groupDotWarn: { backgroundColor: theme.color.warning },
    groupHost: {
      flexShrink: 1,
      ...theme.typography.section,
      color: theme.color.textSecondary,
    },
    groupCount: {
      marginLeft: 'auto',
      ...theme.typography.caption,
      color: theme.color.textMuted,
      flexShrink: 0,
    },
    accountCard: {
      backgroundColor: theme.color.card,
      borderRadius: theme.radius.card,
      overflow: 'hidden',
    },
    row: {
      flexDirection: 'row',
      alignItems: 'center',
    },
    rowDivider: {
      borderTopWidth: 0,
      borderTopColor: theme.color.border,
    },
    rowMain: {
      flex: 1,
      flexDirection: 'row',
      alignItems: 'center',
      gap: 11,
      paddingVertical: theme.space.gap,
      paddingLeft: theme.space.gap + 2,
      paddingRight: theme.space.xs,
    },
    rowBody: { flex: 1 },
    nameLine: {
      flexDirection: 'row',
      alignItems: 'center',
      gap: theme.space.xs,
    },
    name: {
      flexShrink: 1,
      ...theme.typography.listTitle,
      color: theme.color.text,
    },
    badgeCurrent: {
      ...theme.typography.caption,
      color: theme.color.primaryForeground,
      backgroundColor: theme.color.primary,
      borderRadius: theme.radius.pill,
      paddingHorizontal: theme.space.sm,
      paddingVertical: 2,
      overflow: 'hidden',
    },
    badgeExpired: {
      ...theme.typography.caption,
      color: theme.color.warning,
      borderWidth: theme.hairline,
      borderColor: theme.color.warning,
      borderRadius: theme.radius.xs,
      paddingHorizontal: theme.space.xs,
      paddingVertical: 1,
      overflow: 'hidden',
    },
    badgeSignedOut: {
      ...theme.typography.caption,
      color: theme.color.textMuted,
      borderWidth: theme.hairline,
      borderColor: theme.color.borderStrong,
      borderRadius: theme.radius.xs,
      paddingHorizontal: theme.space.xs,
      paddingVertical: 1,
      overflow: 'hidden',
    },
    meta: {
      marginTop: 2,
      ...theme.typography.caption,
      color: theme.color.textMuted,
    },
    remove: {
      height: 44,
      paddingHorizontal: theme.space.gap,
      alignItems: 'center',
      justifyContent: 'center',
    },
    removeText: {
      ...theme.typography.label,
      color: theme.color.danger,
    },
    /* 底部固定按钮区：与滚动内容分开，账号再多也不会把它挤走 */
    footer: {
      paddingHorizontal: theme.space.md,
      paddingTop: theme.space.sm,
      backgroundColor: theme.color.bg,
    },

    error: {
      marginTop: theme.space.sm,
      ...theme.typography.description,
      color: theme.color.danger,
    },
    pressed: { opacity: 0.75 },
  });

export default LoginScreen;
