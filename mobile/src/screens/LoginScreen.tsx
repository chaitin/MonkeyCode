/**
 * [INPUT]: 依赖登录服务、主题 token、账号分组与 AuthWaitCard。
 * [OUTPUT]: 登录页：有账号时选择账号，无账号时扫码登录，长按入口后可沿用地址授权。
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
  TextInput,
  View,
} from 'react-native';
import { HapticPressable } from '../ui/HapticPressable';
import {
  SettingsScope,
  SettingsCard,
  SettingsPressable,
  SettingsButton,
  SettingsInput,
} from '../ui/settings/controls';
import { SettingsHeader } from '../ui/settings/SettingsPage';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { useBottomBarInset } from '../ui/keyboard';

import { AuthWaitCard } from '../components/AuthWaitCard';
import { BottomSheet } from '../components/BottomSheet';
import { Avatar } from '../components/Avatar';
import { DEFAULT_SERVER_URL } from '../config';
import { auth } from '../auth/session';
import { ScanLoginButton } from '../components/ScanLoginButton';
import type { PairPayload } from '../lib/qr-payload';
import {
  beginServerLogin,
  brandingMessage,
  loginErrorMessage,
  normalizeServerInput,
} from '../auth/login-flow';
import { groupAccounts } from '../lib/accounts';
import { createLogger, describeError } from '../lib/log';
import { saveServerUrl } from '../lib/secure-store';
import type { AccountHealth, AccountSummary, AuthService } from '../services';
import type { AuthSession } from '../types';
import { Icon } from '../ui/Icon';
import { keyboardInset, useKeyboardHeight } from '../ui/keyboard';
import { type Theme } from '../ui/theme';
import { useMotionReduced } from '../ui/motion';
import { useStyles, useTheme } from '../ui/ThemeProvider';
import {
  ENTRANCE,
  ENTRANCE_EASING,
  SCENE_IN_MS,
  SCENE_IN_OFFSET,
  SCENE_OUT_MS,
} from './login-animation';

const log = createLogger('login-screen');

export interface LoginScreenProps {
  /** 登录成功或切换账号成功 */
  onSignedIn?: (session: AuthSession) => void;
  /** 注入服务实例，默认用单例 */
  service?: AuthService;
  /**
   * 从用户切换菜单进入独立账号管理时传 true。
   *
   * 与未登录时看到的登录页是同一个界面、同一套交互，保留相同登录流程，管理模式使用 HeroUI Native：
   * 标题改成「账号管理」，返回原对话；点当前账号也可返回。
   */
  managing?: boolean;
  /** managing 模式下点返回 */
  onBack?: () => void;
  /**
   * 首启引导页带过来的服务器地址。
   *
   * 首次安装时用户已经在 IntroScreen 填过一次地址，这里直接预填并**自动提交**：
   * 引导页与登录页是同一件事的两步，让用户在两屏各填一次地址没有必要，
   * 他会以为自己点错了、或者以为第一屏没生效。
   */
  initialServerUrl?: string;
  onPairing?(payload: PairPayload): void;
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
  hero = false,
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
  hero?: boolean;
}): React.JSX.Element {
  const theme = useTheme();
  const styles = useStyles(makeStyles);
  // 只有仍登录的当前账号才是返回入口；已退出的当前账号必须能重新登录。
  const RowPressable = hero ? SettingsPressable : HapticPressable;
  const activeCurrent = account.isCurrent && account.loggedIn;
  const currentTappable = activeCurrent && onCurrent !== undefined;
  const inactive = (!currentTappable && activeCurrent) || pending || disabled;

  return (
    <View style={[styles.row, divider && styles.rowDivider]}>
      <RowPressable
        accessibilityRole="button"
        accessibilityLabel={
          activeCurrent
            ? currentTappable
              ? `${account.userName}（当前账号），点按离开账号管理`
              : `${account.userName}（当前账号）`
            : account.loggedIn
            ? `切换到 ${account.userName}`
            : `重新登录 ${account.userName}`
        }
        accessibilityState={{ disabled: inactive }}
        testID={`account-row-${account.accountKey}`}
        disabled={inactive}
        onPress={currentTappable ? onCurrent : onPress}
        style={({ pressed }) => [
          styles.rowMain,
          hero && styles.managedRow,
          pressed && styles.pressed,
        ]}
      >
        <Avatar
          userName={account.userName}
          avatarUrl={account.avatarUrl}
          size={hero ? 42 : 34}
          highlighted={account.isCurrent}
        />

        <View style={styles.rowBody}>
          <View style={styles.nameLine}>
            <Text
              numberOfLines={1}
              style={[styles.name, hero && styles.managedName]}
            >
              {account.userName}
            </Text>
            {account.isCurrent ? (
              <Text style={styles.badgeCurrent}>当前</Text>
            ) : null}
            {!account.loggedIn ? (
              <Text style={styles.badgeSignedOut}>已退出</Text>
            ) : health === 'expired' ? (
              <Text
                style={styles.badgeExpired}
                testID={`account-expired-${account.accountKey}`}
              >
                登录已失效
              </Text>
            ) : null}
          </View>
          {account.userEmail ? (
            <Text
              numberOfLines={1}
              style={[styles.meta, hero && styles.managedMeta]}
            >
              {account.userEmail}
            </Text>
          ) : null}
        </View>

        {pending ? (
          <ActivityIndicator size="small" color={theme.color.textMuted} />
        ) : null}
      </RowPressable>

      <RowPressable
        accessibilityRole="button"
        accessibilityLabel={`移除 ${account.userName}`}
        testID={`account-remove-${account.accountKey}`}
        onPress={onRemove}
        hitSlop={8}
        style={({ pressed }) => [styles.remove, pressed && styles.pressed]}
      >
        <Text style={styles.removeText}>删除</Text>
      </RowPressable>
    </View>
  );
}

export function LoginScreen({
  onSignedIn,
  service = auth,
  managing = false,
  onBack,
  initialServerUrl,
  onPairing,
}: LoginScreenProps): React.JSX.Element {
  const motionReduced = useMotionReduced();
  const theme = useTheme();
  const styles = useStyles(makeStyles);
  const [phase, setPhase] = useState<LoginPhase>('idle');
  const [accounts, setAccounts] = useState<AccountSummary[]>([]);
  const [serverUrl, setServerUrl] = useState(DEFAULT_SERVER_URL);
  const [draft, setDraft] = useState(DEFAULT_SERVER_URL);
  const [message, setMessage] = useState('');
  const [manualLogin, setManualLogin] = useState(Boolean(initialServerUrl));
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
      log.warn('读取账号列表失败', describeError(error));
      return [] as AccountSummary[];
    });
    if (!mounted.current) return;
    setAccounts(list);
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

  /**
   * 首启引导页带过来的地址是否已经自动提交过。
   *
   * 用 ref 而不是 state：这个 effect 只该跑一次，重渲染不该再触发一次登录。
   */
  const autoSubmitted = useRef(false);

  useEffect(() => {
    mounted.current = true;
    // 首次进入：回填上次的服务地址，并拉一次账号列表
    (async () => {
      const [stored] = await Promise.all([
        service.lastServerUrl().catch(() => null),
        refreshAccounts(),
      ]);
      if (!mounted.current) return;
      /*
        引导页带来的地址优先于历史记录：它是用户**刚刚**填的。
        填完直接提交，把引导页与登录页合成一步——否则用户要在两屏
        各填一次地址，还会以为前一屏没生效。
      */
      const fromIntro = initialServerUrl?.trim();
      const next = fromIntro || stored;
      if (next) {
        setServerUrl(next);
        setDraft(next);
      }
      if (fromIntro && !autoSubmitted.current) {
        autoSubmitted.current = true;
        // 等这一帧的 state 落地再提交：start() 读的是 serverUrl
        setTimeout(() => {
          if (!mounted.current) return;
          start(fromIntro).catch(() => undefined);
        }, 0);
      }
    })().catch(() => undefined);
    return () => {
      mounted.current = false;
    };
    // start 故意不进依赖：它每次渲染都是新函数，会让这个 effect 反复跑
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [initialServerUrl, refreshAccounts, service]);

  /**
   * 浏览器授权完成会把 App 拉回前台。
   * 趁这个时机把状态从「等浏览器」推进到「正在登录」，
   * 否则换票那一两秒界面还停在「请在浏览器中完成授权」。
   */
  useEffect(() => {
    const subscription = AppState.addEventListener('change', next => {
      log.info('AppState 变化', { next });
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
        setMessage('服务地址不合法，请检查后重试');
        return;
      }
      log.info('点击登录', { serverUrl: target });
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
      log.info('选择已有账号', {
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
            setMessage('该账号的登录已失效，请重新登录');
            setServerUrl(account.serverUrl);
            setDraft(account.serverUrl);
            return;
          }
          onSignedIn?.(session);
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
      await start(account.serverUrl);
    },
    [onSignedIn, service, start],
  );

  const remove = useCallback(
    (account: AccountSummary) => {
      const doRemove = () => {
        service
          .removeAccount(account.accountKey)
          .then(refreshAccounts)
          .catch(error => {
            log.warn('移除账号失败', describeError(error));
            setMessage('移除失败，请重试');
          });
      };
      Alert.alert(
        '移除账号',
        `将从本机移除「${account.userName}」的登录凭据。你在该账号下的数据不会被删除。`,
        [
          { text: '取消', style: 'cancel' },
          { text: '移除', style: 'destructive', onPress: doRemove },
        ],
      );
    },
    [refreshAccounts, service],
  );

  // 全屏出血：自己算安全区，顶部标题贴着状态栏下沿。
  const insets = useSafeAreaInsets();
  // 根容器只让键盘；账号页底部的「添加服务器」自己让出系统导航区。
  const barInset = useBottomBarInset();

  /**
   * 场景切换：list ↔ add。
   *
   * 只让内容淡出淡入，不换整页：账号列表和服务表单共用同一个容器，
   * 高度变化交给内容自己撑开。
   */
  const cardOpacity = useRef(new Animated.Value(1)).current;
  const sceneShift = useRef(new Animated.Value(0)).current;
  const [switching, setSwitching] = useState(false);

  type Scene = 'list' | 'add';
  const sceneAnimation = useRef<Animated.CompositeAnimation | null>(null);
  const pendingScene = useRef<Scene | null>(null);
  useEffect(() => {
    if (!motionReduced) return;
    sceneAnimation.current?.stop();
    sceneAnimation.current = null;
    if (pendingScene.current) setScene(pendingScene.current);
    pendingScene.current = null;
    cardOpacity.setValue(1);
    sceneShift.setValue(0);
    setSwitching(false);
  }, [cardOpacity, motionReduced, sceneShift]);
  useEffect(() => () => sceneAnimation.current?.stop(), []);
  const [scene, setScene] = useState<Scene>('list');
  /**
   * 「添加服务器」弹窗。
   *
   * 已有账号时点按钮弹窗而不是整页切换：切页会把账号列表整块换掉，
   * 填完地址取消回来还要再等一次过渡，而这里只是「再加一台」的动作。
   * 没有任何账号时才用整页表单（02a）——那时它就是首屏。
   */
  const [addDialog, setAddDialog] = useState(false);
  /*
    Modal 是独立窗口，App 根容器的键盘 padding 管不到它。
    这里单独取一次键盘高度，把弹窗整体顶到键盘上方——
    否则输入框会被键盘盖住，而且点击坐标偏移会关掉弹窗（真机实测）。
  */
  const keyboard = useKeyboardHeight();
  const dialogPad = keyboardInset(keyboard);
  /** 弹窗是独立窗口，根容器的底部让位对它无效：键盘与导航栏取较大者自己让 */
  const dialogInset = Math.max(insets.bottom, dialogPad);
  /** 用户手动切过场景后，账号列表异步返回就不该再覆盖他的选择 */
  const sceneTouched = useRef(false);

  const groups = groupAccounts(accounts);
  const hasAccounts = groups.length > 0;

  useEffect(() => {
    if (!accountsLoaded || sceneTouched.current) return;
    setScene(groups.length > 0 ? 'list' : 'add');
  }, [accountsLoaded, groups.length]);

  const goScene = useCallback(
    (next: Scene) => {
      if (next === scene || switching) return;
      sceneTouched.current = true;
      setSwitching(true);
      setMessage('');
      if (motionReduced) {
        setScene(next);
        cardOpacity.setValue(1);
        sceneShift.setValue(0);
        setSwitching(false);
        return;
      }

      pendingScene.current = next;
      const exit = Animated.parallel([
        Animated.timing(cardOpacity, {
          toValue: 0,
          duration: SCENE_OUT_MS,
          easing: ENTRANCE_EASING,
          useNativeDriver: true,
        }),
        Animated.timing(sceneShift, {
          toValue: -8,
          duration: SCENE_OUT_MS,
          easing: ENTRANCE_EASING,
          useNativeDriver: true,
        }),
      ]);
      sceneAnimation.current = exit;
      exit.start(({ finished }) => {
        if (!finished) return;
        setScene(next);
        cardOpacity.setValue(0);
        sceneShift.setValue(SCENE_IN_OFFSET);
        const entrance = Animated.parallel([
          Animated.timing(cardOpacity, {
            toValue: 1,
            duration: SCENE_IN_MS,
            easing: ENTRANCE_EASING,
            useNativeDriver: true,
          }),
          Animated.timing(sceneShift, {
            toValue: 0,
            duration: SCENE_IN_MS,
            easing: ENTRANCE_EASING,
            useNativeDriver: true,
          }),
        ]);
        sceneAnimation.current = entrance;
        entrance.start(({ finished: completed }) => {
          if (!completed) return;
          sceneAnimation.current = null;
          pendingScene.current = null;
          setSwitching(false);
        });
      });
    },
    [cardOpacity, motionReduced, scene, sceneShift, switching],
  );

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

  /**
   * 内容的最终样式：入场淡入 × 场景切换淡出淡入；位移相加。
   * 相乘而不是相加，任何一段为 0 时内容都不可见，不会出现半透明残影。
   */
  const formStyle = {
    opacity: Animated.multiply(formIn, cardOpacity),
    transform: [
      {
        translateY: Animated.add(
          formIn.interpolate({
            inputRange: [0, 1],
            outputRange: [ENTRANCE.formOffset, 0],
          }),
          sceneShift,
        ),
      },
    ],
  };

  // probing 也算忙：探针在跑时不能让用户再点一次
  const busy =
    phase === 'probing' ||
    phase === 'opening_browser' ||
    phase === 'exchanging';
  const canSubmit = !busy && normalizeServerInput(draft) !== null;

  /** 校验当前输入并发起登录。各处按钮共用，避免判断分叉。 */
  const submitServer = useCallback(() => {
    const normalized = normalizeServerInput(draft);
    if (!normalized) {
      setMessage('服务地址不合法，请检查后重试');
      return;
    }
    setMessage('');
    setServerUrl(normalized);
    setDraft(normalized);
    /*
      先收起弹窗再发起登录。

      弹窗里的表单只该停留在「填地址」这一步：一旦点了继续登录，
      用户要么看到内嵌授权页、要么被送到系统浏览器，都不该再看到输入框。
      之前不收弹窗，从浏览器回到前台的那一瞬 phase 还没推到 exchanging，
      弹窗会先按 idle 渲染一次表单——看起来就是地址输入框闪了一下。
    */
    setAddDialog(false);
    start(normalized).catch(() => undefined);
  }, [draft, start]);

  /**
   * 错误行；两个场景共用。
   *
   * 弹窗在点继续登录时就收起了，所以失败信息落在主页面上：
   * 用户从授权页回来看到的是账号列表加一句原因，而不是又弹回表单。
   */
  const feedback = message ? (
    <Text style={styles.error} testID="login-error">
      {message}
    </Text>
  ) : null;

  /**
   * 关闭等待卡片。
   *
   * 只收起这一屏的等待状态，不假装能中止浏览器里的授权：
   * 用户若已完成授权，登录仍会在回调到达时完成；重新发起登录则会让
   * 上一轮作废（auth.signIn 内部会取消旧 waiter）。
   */
  const cancelWait = useCallback(() => {
    setPhase('idle');
    if (hasAccounts) {
      goScene('list');
    } else {
      setMessage('已取消等待，可重新发起登录');
    }
  }, [goScene, hasAccounts]);

  /** 备用地址登录：有账号时复用原地址弹窗，没有账号时就地显示表单。 */
  const openAdd = useCallback(() => {
    if (switching) return;
    setMessage('');
    if (hasAccounts) {
      setAddDialog(true);
      return;
    }
    setManualLogin(true);
    goScene('add');
  }, [goScene, hasAccounts, switching]);

  const closeAddDialog = useCallback(() => setAddDialog(false), []);

  const contentTop = managing ? 8 : insets.top + theme.space.lg;
  const PageRoot = SettingsScope;
  const AccountCard = managing ? SettingsCard : View;
  const FormCard = managing ? SettingsCard : View;
  const Action = managing ? SettingsButton : HapticPressable;
  const ActionLabel = managing ? SettingsButton.Label : Text;
  const ServerInput = managing ? SettingsInput : TextInput;

  /** 顶部标题与说明：两个场景各有一套固定文案。 */
  const header = (
    <View style={styles.header}>
      {!managing ? (
        <Text style={styles.title}>
          {scene === 'list'
            ? '选择账号'
            : manualLogin
            ? '登录服务器'
            : '扫码登录'}
        </Text>
      ) : null}
      <Text style={[styles.lede, managing && styles.managedLede]}>
        {scene === 'list'
          ? managing
            ? '管理已登录的账号，或添加其他服务器。'
            : '同一台手机可以登录多台服务器，任务会跟着所选账号走。'
          : manualLogin
          ? '登录后即可把手机变成电脑的遥控器。'
          : '在电脑端打开手机登录二维码，扫描后确认配对。'}
      </Text>
    </View>
  );

  /**
   * 服务器地址表单。
   *
   * 同一个表单有两个容器：没有任何账号时是整页（02a），
   * 已有账号时放进底部弹窗。表单本身不关心自己在哪，只按 insideDialog
   * 决定取消按钮的行为与标题。
   */
  const renderAddForm = (insideDialog = false): React.ReactNode => (
    <>
      <FormCard
        style={[
          insideDialog ? styles.dialogCard : styles.card,
          managing && styles.managedForm,
        ]}
      >
        <Text style={[styles.label, managing && styles.managedLabel]}>
          服务器地址
        </Text>
        <View style={[styles.inputShell, managing && styles.managedInputShell]}>
          <Icon name="server" size={16} color={theme.color.textFaint} />
          <ServerInput
            value={draft}
            onChangeText={setDraft}
            autoCapitalize="none"
            autoCorrect={false}
            keyboardType="url"
            placeholder="https://work.chaitin.net"
            placeholderTextColor={theme.color.textFaint}
            style={[styles.input, managing && styles.managedInput]}
            testID="login-server-input"
            onSubmitEditing={submitServer}
            returnKeyType="done"
            editable={!busy}
            autoFocus={insideDialog}
          />
        </View>
        <Text style={styles.hint}>
          填你所在团队的服务器地址，只填域名也行，会自动补 https。
        </Text>

        {phase === 'probing' ? (
          <View style={styles.teamRow} testID="login-probing">
            <ActivityIndicator size="small" color={theme.color.textMuted} />
            <Text style={styles.teamText}>正在确认服务器…</Text>
          </View>
        ) : null}

        <Action
          accessibilityRole="button"
          accessibilityState={{ disabled: !canSubmit }}
          testID="login-submit"
          disabled={!canSubmit}
          onPress={submitServer}
          style={({ pressed }) => [
            styles.button,
            managing && styles.managedButton,
            !canSubmit && styles.buttonDisabled,
            pressed && styles.pressed,
          ]}
        >
          <ActionLabel
            numberOfLines={1}
            style={[styles.buttonText, !canSubmit && styles.buttonTextDisabled]}
          >
            继续登录
          </ActionLabel>
        </Action>

        {/*
          整页表单只有在没有任何账号时才出现，那时没有「上一步」可回，
          所以不画取消；弹窗里取消就是关掉它。
        */}
        {insideDialog ? (
          <Action
            {...(managing ? { variant: 'ghost' as const } : {})}
            accessibilityRole="button"
            accessibilityLabel="取消，关闭添加服务器"
            testID="login-server-cancel"
            onPress={closeAddDialog}
            style={({ pressed }) => [
              styles.buttonGhost,
              styles.buttonStacked,
              managing && styles.managedCancel,
              pressed && styles.pressed,
            ]}
          >
            <ActionLabel style={styles.buttonGhostText}>取消</ActionLabel>
          </Action>
        ) : null}

        {feedback}
      </FormCard>
    </>
  );

  /**
   * 关闭内嵌授权页。
   *
   * 只收起这一屏，不假装能中止服务端的授权：
   * 若用户其实已在别处授权完，回调仍会到达并把登录做完。
   */
  return (
    <PageRoot style={styles.screen}>
      {managing && onBack ? (
        <SettingsHeader
          title="账号管理"
          onBack={onBack}
          backTestID="accounts-back"
        />
      ) : null}
      <ScrollView
        style={styles.scroll}
        contentContainerStyle={[
          styles.content,
          managing && styles.managedContent,
          {
            paddingTop: contentTop,
            paddingBottom: theme.space.xl,
          },
        ]}
        keyboardShouldPersistTaps="handled"
        showsVerticalScrollIndicator={false}
      >
        <Animated.View style={formStyle}>
          {header}

          {scene === 'list' ? (
            <>
              {/* 按服务器 host 分组：组头在卡片外，卡片只装账号 */}
              <View style={styles.groups}>
                {groups.map(group => {
                  // 组内全部有效才亮绿灯；有已退出/失效的账号就用警示色
                  const healthy = group.accounts.every(
                    account =>
                      account.loggedIn &&
                      health[account.accountKey] !== 'expired',
                  );
                  return (
                    <View key={group.host}>
                      <View style={styles.groupHead}>
                        <View
                          style={[
                            styles.groupDot,
                            healthy
                              ? styles.groupDotOnline
                              : styles.groupDotWarn,
                          ]}
                        />
                        <Text numberOfLines={1} style={styles.groupHost}>
                          {group.host}
                        </Text>
                        <Text style={styles.groupCount}>
                          {group.accounts.length} 个账号
                        </Text>
                      </View>

                      <AccountCard
                        style={[
                          styles.accountCard,
                          managing && styles.heroCard,
                        ]}
                      >
                        {group.accounts.map((account, index) => (
                          <AccountRow
                            hero={managing}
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
                      </AccountCard>
                    </View>
                  );
                })}
              </View>

              {feedback}
            </>
          ) : phase === 'opening_browser' ? (
            /*
              等待浏览器授权：用说明卡片替换表单。
              有账号时可取消回列表（取消的是这一屏的等待，不是浏览器里的授权）；
              首次启动无账号可回，就不显示取消按钮。
            */
            <View style={styles.waitWrap}>
              <AuthWaitCard serverUrl={serverUrl} onCancel={cancelWait} />
            </View>
          ) : phase === 'exchanging' ? (
            <View style={styles.statusCard}>
              <ActivityIndicator size="small" color={theme.color.textMuted} />
              <Text style={styles.statusText}>正在换取登录凭据…</Text>
            </View>
          ) : manualLogin ? (
            renderAddForm()
          ) : (
            <ScanLoginButton
              testID="login-scan-login"
              onPairing={onPairing}
              onManualLogin={openAdd}
              disabled={busy || switching}
            />
          )}
        </Animated.View>
      </ScrollView>

      {/*
        扫码登录固定在页面底部。
        放在滚动内容里时它会跟着账号数量往下走：账号一多就滚出屏幕，
        用户得先滑到底才能找到「再加一台」的入口。
      */}
      {scene === 'list' ? (
        <View
          style={[
            styles.footer,
            managing && styles.managedFooter,
            // 系统导航区由这一层让出，根容器只让键盘
            { paddingBottom: theme.space.gap + barInset },
          ]}
        >
          <ScanLoginButton
            testID="login-server-display"
            onPairing={onPairing}
            onManualLogin={openAdd}
            disabled={switching || busy}
          />
        </View>
      ) : null}

      {/*
        已有账号时的「添加服务器」：底部弹窗，不打断账号列表。

        用 BottomSheet 而不是 Modal + animationType="slide"：自带 slide 会把
        遮罩和面板当成一整块往上推，背景看起来像被「揭开」；这里与设备切换
        弹层同一套动效——遮罩原地淡入、面板从屏底滑上来。
      */}
      <BottomSheet
        visible={addDialog}
        onClose={closeAddDialog}
        backdropLabel="关闭添加服务器"
        backdropTestID="add-server-backdrop"
        sheetTestID="add-server-sheet"
        sheetStyle={dialogInset > 0 ? { marginBottom: dialogInset } : undefined}
        contentStyle={styles.sheetBody}
      >
        <View style={styles.sheetHeader}>
          <Text style={styles.sheetTitle}>添加服务器</Text>
          <Text style={styles.sheetLede}>
            登录后可以在这台服务器上的电脑之间切换任务。
          </Text>
        </View>
        {/*
          弹窗只承载「填地址」这一步。

          点继续登录后弹窗会先收起（见 submitServer）：接下来的等待授权、
          换票、失败提示都交给整页——弹窗留在原地会与内嵌授权页抢层级，
          从浏览器回来时还会先闪一下这张表单。
        */}
        {renderAddForm(true)}
      </BottomSheet>
    </PageRoot>
  );
}

const makeStyles = (theme: Theme) =>
  StyleSheet.create({
    managedContent: { paddingHorizontal: theme.gutter },
    managedFooter: {
      paddingHorizontal: theme.gutter,
      paddingTop: 12,
      borderTopWidth: 0,
      borderTopColor: theme.color.border,
    },
    managedLede: {
      ...theme.typography.description,
    },
    managedForm: {
      backgroundColor: 'transparent',
      borderRadius: 0,
      paddingHorizontal: theme.gutter,
    },
    managedLabel: {
      ...theme.typography.section,
    },
    managedInputShell: {
      height: 52,
      borderRadius: 12,
      borderWidth: 0,
      backgroundColor: theme.color.bgSubtle,
      paddingHorizontal: 14,
    },
    managedInput: {
      minHeight: 0,
      height: 50,
      ...theme.typography.inputSingleLine,
      backgroundColor: 'transparent',
      padding: 0,
    },
    managedButton: { height: 52, borderRadius: 14 },
    managedCancel: {
      borderWidth: 0,
      height: 44,
      backgroundColor: 'transparent',
    },
    managedAdd: { height: 52, borderRadius: 14, marginTop: 0 },
    managedRow: { paddingVertical: 18, paddingLeft: 18, gap: 12 },
    managedName: {
      ...theme.typography.listTitle,
    },
    managedMeta: {
      ...theme.typography.caption,
      marginTop: 5,
    },
    settingsBack: {
      alignSelf: 'flex-start',
      width: 44,
      height: 44,
      borderRadius: 22,
      marginBottom: 20,
    },
    heroCard: { borderRadius: 18 * theme.scale },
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
      ...theme.typography.codeCaption,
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

    /* 添加服务器弹窗 */
    /** 弹层内容区：面板本体的圆角与底色由 BottomSheet 负责，这里只加内边距 */
    sheetBody: {
      paddingBottom: theme.space.lg,
    },
    sheetHeader: {
      paddingHorizontal: theme.space.md,
      paddingTop: theme.space.md,
      paddingBottom: theme.space.md,
    },
    sheetTitle: {
      ...theme.typography.title,
      color: theme.color.text,
    },
    sheetLede: {
      marginTop: theme.space.xs,
      ...theme.typography.description,
      color: theme.color.textSecondary,
    },
    /** 弹窗里的表单不再需要整页卡片的边距与底色 */
    dialogCard: {
      paddingHorizontal: theme.space.md,
    },

    addServer: {
      marginTop: theme.space.lg,
      height: 50,
      borderRadius: theme.radius.lg,
      flexDirection: 'row',
      alignItems: 'center',
      justifyContent: 'center',
      gap: theme.space.sm,
      backgroundColor: theme.color.primary,
    },
    addServerText: {
      ...theme.typography.label,
      color: theme.color.primaryForeground,
    },
    waitWrap: { marginTop: theme.space.lg },
    statusCard: {
      marginTop: theme.space.lg,
      padding: theme.space.md,
      flexDirection: 'row',
      alignItems: 'center',
      gap: theme.space.gap,
      backgroundColor: theme.color.card,
      borderRadius: theme.radius.card,
    },
    statusText: {
      ...theme.typography.description,
      color: theme.color.textSecondary,
    },
    card: {
      marginTop: theme.space.lg,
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
    /** 团队名称行：探针结果的唯一可见证据，放在说明与按钮之间 */
    teamRow: {
      flexDirection: 'row',
      alignItems: 'center',
      gap: theme.space.xs,
      marginTop: theme.space.sm,
    },
    teamText: {
      flexShrink: 1,
      ...theme.typography.description,
      color: theme.color.textSecondary,
    },
    button: {
      marginTop: theme.space.md,
      height: 50,
      borderRadius: theme.radius.lg,
      alignItems: 'center',
      justifyContent: 'center',
      backgroundColor: theme.color.primary,
    },
    buttonDisabled: { backgroundColor: theme.color.border },
    buttonText: {
      ...theme.typography.label,
      color: theme.color.primaryForeground,
    },
    buttonTextDisabled: { color: theme.color.textMuted },
    buttonStacked: { marginTop: theme.space.sm },
    buttonGhost: {
      height: 50,
      borderRadius: theme.radius.lg,
      alignItems: 'center',
      justifyContent: 'center',
      borderWidth: theme.hairline,
      borderColor: theme.color.borderStrong,
    },
    buttonGhostText: {
      ...theme.typography.label,
      color: theme.color.text,
    },
    error: {
      marginTop: theme.space.sm,
      ...theme.typography.description,
      color: theme.color.danger,
    },
    pressed: { opacity: 0.75 },
  });

export default LoginScreen;
