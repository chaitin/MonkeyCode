/**
 * [INPUT]: 依赖主题 token、ui/Icon、安全区与 RN 的 Animated/AppState。
 * [OUTPUT]: 无可用设备时的引导页（原型 03）：三步安装指引 + 呼吸圆点 + 等待设备上线。
 * [POS]: 已登录但设备目录里没有可连设备时的整页态；没有头部与底栏，自己管安全区。
 * [PROTOCOL]: 「已发现 N 台」来自 store/devices 的目录条数，不是可连台数，
 *             所以文案不能写「N 台可用」——那和这一页的结论正好相反。
 */

import React, { useEffect, useRef } from 'react';
import {
  Animated,
  AppState,
  ScrollView,
  StyleSheet,
  Text,
  View,
} from 'react-native';
import { HapticPressable } from '../ui/HapticPressable';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { useBottomBarInset } from '../ui/keyboard';

import { Icon } from '../ui/Icon';
import { type Theme } from '../ui/theme';
import { useMotionReduced } from '../ui/motion';
import { t } from '../i18n';
import { useStyles, useTheme } from '../ui/ThemeProvider';

/**
 * 引导页的两种状态。
 *
 * setup     ：一台设备都没有 → 三步全走（安装、登录、开远程访问）
 * enable    ：账号下已经有装了 MonkeyAI 的设备，但没有一台开了远程访问
 *             → 前两步已经完成，只差第三步
 */
export type NoDeviceState = 'setup' | 'enable';

export interface NoDeviceScreenProps {
  /** 当前登录的服务器地址，展示在指引第二步 */
  serverUrl: string;
  /** 目录里已有的设备台数（含不可连） */
  deviceCount: number;
  /**
   * 已安装但没开远程访问。
   *
   * 由调用方从设备目录算：有设备、且有设备是 `remote_disabled`。
   * 命中时前两步显示为完成态，标题改成「开启桌面端远程访问」。
   */
  state?: NoDeviceState;
  /**
   * 重新拉一次目录。
   *
   * 页面挂载后会每 3 秒调一次（见 DEVICE_WAIT_POLL_MS），
   * 调用方应当用静默刷新，避免轮询把页面切进 loading。
   * 必须是稳定引用：引用一变定时器就会重建。
   */
  onRefresh(): void;
  /** 回账号页换账号 */
  /**
   * 返回账号列表。
   *
   * 不传时整个返回按钮不渲染：这一页有时作为任务页的内容区出现，
   * 那时顶部已经有「任务」大标题，再放一个返回箭头会让人以为能退回上一层。
   */
  onBack?(): void;
}

/** 桌面端下载页。只作为正文里的文字出现，不再有跳转按钮。 */
const GUIDE_URL = 'https://work.baizhi.cloud';
/** 一次呼吸的时长：太短像闪烁，太长看不出在动。 */
const PULSE_DURATION_MS = 1800;

/**
 * 等待页的检测间隔。
 *
 * 比设备列表的静默刷新（30 秒）快得多：用户此刻就蹲在电脑前装桌面端，
 * 装完抬头看手机，30 秒的空窗会被当成「没生效」。
 * 3 秒一次只是读一次设备目录（几百字节），且只在页面可见时跑。
 */
export const DEVICE_WAIT_POLL_MS = 3_000;

/**
 * 无可用设备引导页。
 *
 * 这里的等待状态不是「加载中」，是「等你在电脑上装好」——
 * 所以没有转圈进度条，只有一句说明 + 一个呼吸圆点，让人知道页面还活着。
 */
export function NoDeviceScreen({
  serverUrl,
  deviceCount,
  state = 'setup',
  onRefresh,
  onBack,
}: NoDeviceScreenProps): React.JSX.Element {
  const theme = useTheme();
  const motionReduced = useMotionReduced();
  const styles = useStyles(makeStyles);
  const insets = useSafeAreaInsets();
  // 根容器只让键盘；这一条贴底说明自己让出系统导航区。
  const barInset = useBottomBarInset();

  /*
    定期检测设备是否出现。

    这一页的存在意义是「等用户去电脑上装好」——装完之后设备会出现在账号目录里，
    App 的 entryState 一看到可连设备就把路由切回任务列表（见 App 的路由同步 effect）。
    所以这里只需要把「拉目录」这件事变成自动的，不再依赖用户点按钮。

    回到前台立刻补一次：后台期间定时器会被系统冻结，
    用户从电脑前回到手机时看到的可能就是几分钟前的目录。
  */
  useEffect(() => {
    onRefresh();
    const timer = setInterval(onRefresh, DEVICE_WAIT_POLL_MS);
    const subscription = AppState.addEventListener('change', next => {
      if (next === 'active') onRefresh();
    });
    return () => {
      clearInterval(timer);
      subscription.remove();
    };
  }, [onRefresh]);

  /*
    呼吸圆点：一个 Animated 值从 0 循环到 1，再按三角波插值成透明度。

    不写成 Animated.sequence(正向, 反向) + Animated.loop：那个组合不是原生驱动，
    循环靠 JS 同步重启。jest 里 TimingAnimation 被换成「立刻跳到终值」，
    于是 loop 变成同步递归，直接把调用栈打爆。
    单个 timing + 原生驱动走的是 _startNativeLoop，不经过 JS 回调，测试与真机都稳。
  */
  const phase = useRef(new Animated.Value(0)).current;
  useEffect(() => {
    if (motionReduced) {
      phase.setValue(0);
      return;
    }
    const loop = Animated.loop(
      Animated.timing(phase, {
        toValue: 1,
        duration: PULSE_DURATION_MS,
        useNativeDriver: true,
      }),
    );
    loop.start();
    return () => loop.stop();
  }, [motionReduced, phase]);

  const pulseOpacity = phase.interpolate({
    inputRange: [0, 0.5, 1],
    outputRange: [1, 0.28, 1],
  });

  return (
    <View style={styles.screen} testID="no-device-screen">
      {onBack ? (
        <View
          style={[styles.topbar, { paddingTop: insets.top + theme.space.gap }]}
        >
          <HapticPressable
            accessibilityRole="button"
            accessibilityLabel={t('device.backToAccounts')}
            testID="no-device-back"
            hitSlop={6}
            onPress={onBack}
            style={({ pressed }) => [styles.back, pressed && styles.pressed]}
          >
            <Icon
              name="chevron-left"
              size={16}
              color={theme.color.textSecondary}
            />
          </HapticPressable>
        </View>
      ) : (
        // 作为任务页内容区时没有返回按钮，但仍要留出状态栏的高度
        <View style={{ height: insets.top }} />
      )}

      <ScrollView
        style={styles.main}
        contentContainerStyle={styles.mainBody}
        keyboardShouldPersistTaps="handled"
      >
        <View style={styles.hero}>
          <Text style={styles.heroTitle}>
            {state === 'enable' ? t('device.enableRemote') : t('device.installDesktop')}
          </Text>
          <Text style={styles.heroText}>
            {state === 'enable' ? t('device.onlyLastStep') : t('device.intro')}
          </Text>
        </View>

        <View style={styles.steps}>
          <Step
            number="01"
            testID="no-device-step-01"
            done={state === 'enable'}
            title={
              <Text style={styles.stepTitle}>
                {t('uiX.stepTo')}{' '}
                <Text style={styles.monoStrong}>
                  {GUIDE_URL.replace('https://', '')}
                </Text>{' '}
                {t('vx.downloadDesktop')}
              </Text>
            }
            description={t('device.requirements')}
            first
          />

          <Step
            number="02"
            testID="no-device-step-02"
            done={state === 'enable'}
            title={<Text style={styles.stepTitle}>{t('device.sameAccount')}</Text>}
            description={
              // 没有服务器地址时这句没有信息量，整句省略
              serverUrl ? (
                <>
                  {t('device.serverPrefix')}{' '}
                  <Text style={styles.mono}>{serverUrl}</Text>{' '}
                  {t('device.serverSuffix')}
                </>
              ) : null
            }
          />

          <Step
            number="03"
            testID="no-device-step-03"
            title={
              <Text style={styles.stepTitle}>{t('device.enableDesktopRemote')}</Text>
            }
            description={t('device.stepEnableHint')}
          />
        </View>

        <View
          style={styles.statusBar}
          testID="no-device-status"
          accessibilityLiveRegion="polite"
          accessibilityLabel={t('device.waitingWithCount', {
            count: deviceCount,
          })}
        >
          <Animated.View style={[styles.pulseDot, { opacity: pulseOpacity }]} />
          <Text style={styles.statusText}>
            {deviceCount > 0 ? (
              <>
                {t('device.noneReachable')}
                <Text style={styles.statusCount}>
                  {t('device.units', { count: deviceCount })}
                </Text>
              </>
            ) : (
              t('device.waiting')
            )}
          </Text>
        </View>
      </ScrollView>

      {/*
        这一页是独立的全屏路由，**没有底部胶囊**（改造前它曾经嵌在任务页里，
        那时必须让出 dockInset）。现在只让系统导航区。

        底部不再放按钮：这一页在等用户去电脑上装东西，装完设备会自己出现。
        「我已完成上述步骤」「查看安装指引」两个按钮都要求用户回头来点一次，
        而页面本来就知道设备有没有出现——按钮只是把自动检测该做的事交给用户。
        下载地址已经在第一步的正文里，不需要单独一个按钮再跳一次浏览器。
      */}
      <View
        style={[
          styles.footer,
          // 系统导航区由这一层让出，根容器只让键盘
          { paddingBottom: theme.space.gap + 6 + barInset },
        ]}
      >
        <Text style={styles.footerHint}>{t('device.autoDetect')}</Text>
      </View>
    </View>
  );
}

interface StepProps {
  /** 两位编号：01 / 02 / 03 */
  number: string;
  /** 测试用标识；完成态另给一个 done 后缀，便于断言「第几步打勾了」 */
  testID?: string;
  title: React.ReactNode;
  /** 说明；null 表示这一步没有补充说明，不留空行 */
  description: React.ReactNode;
  /** 第一步不画上分隔线 */
  first?: boolean;
  /**
   * 这一步已经完成。
   *
   * 徽标换成绿勾、整行带一层浅绿底、说明降到更弱的颜色：
   * 用户一眼就能看出「剩下的只有第三步」，不用把三步都重读一遍再判断自己做到哪了。
   */
  done?: boolean;
}

/** 编号 + 标题 + 说明的一步。 */
function Step({
  number,
  title,
  description,
  first,
  done = false,
  testID,
}: StepProps): React.JSX.Element {
  const theme = useTheme();
  const styles = useStyles(makeStyles);
  return (
    <View
      testID={testID ? (done ? `${testID}-done` : testID) : undefined}
      style={[
        styles.step,
        !first && styles.stepDivider,
        // 完成的那几行铺浅绿底：勾只是一个小标记，底色才能让「已完成」成片读出来
        done && styles.stepDone,
      ]}
    >
      <View style={[styles.numberBadge, done && styles.numberBadgeDone]}>
        {done ? (
          <Icon
            name="check"
            size={13}
            color={theme.color.success}
            strokeWidth={2}
          />
        ) : (
          <Text style={styles.numberText}>{number}</Text>
        )}
      </View>
      <View style={styles.stepBody}>
        {title}
        {description ? (
          <Text style={[styles.stepText, done && styles.stepTextDone]}>
            {description}
          </Text>
        ) : null}
      </View>
    </View>
  );
}

const makeStyles = (theme: Theme) =>
  StyleSheet.create({
    screen: { flex: 1, backgroundColor: theme.color.bg },
    topbar: {
      flexDirection: 'row',
      alignItems: 'center',
      paddingHorizontal: theme.space.lg - 2,
    },
    back: {
      alignItems: 'center',
      justifyContent: 'center',
      width: 34,
      height: 34,
      borderRadius: theme.radius.md + 2,
      borderWidth: theme.hairline,
      borderColor: theme.color.border,
      backgroundColor: theme.color.bgSubtle,
    },
    pressed: { opacity: 0.6 },

    main: { flex: 1 },
    mainBody: {
      paddingHorizontal: theme.space.lg - 2,
      // 底部由 footer 自己的 padding 决定，这里只留内容与 footer 之间的呼吸
      paddingBottom: theme.space.gap,
    },

    hero: { paddingTop: theme.space.lg + 2 },
    heroTitle: {
      ...theme.typography.display,
      color: theme.color.text,
    },
    heroText: {
      marginTop: theme.space.sm + 2,
      ...theme.typography.description,
      color: theme.color.textSecondary,
    },

    steps: {
      marginTop: theme.space.lg + 2,
      borderRadius: theme.radius.card,
      backgroundColor: theme.color.card,
      overflow: 'hidden',
    },
    step: {
      flexDirection: 'row',
      gap: theme.space.gap,
      paddingVertical: theme.space.md,
      paddingHorizontal: theme.space.md - 2,
    },
    stepDivider: {
      borderTopWidth: 0,
      borderTopColor: theme.color.border,
    },
    /**
     * 已完成的一步：整行铺浅绿底。
     *
     * 用 successBg（与编号徽标同一族色，深浅主题各自压过一层），
     * 而不是自己叠一层 rgba —— 那样浅色主题下会泛灰。
     */
    stepDone: { backgroundColor: theme.color.successBg },
    numberBadge: {
      alignItems: 'center',
      justifyContent: 'center',
      width: 24,
      height: 24,
      borderRadius: theme.radius.sm,
      borderWidth: theme.hairline,
      borderColor: theme.color.border,
      backgroundColor: theme.color.bgPressed,
    },
    numberBadgeDone: { backgroundColor: theme.color.successBg },
    stepTextDone: { color: theme.color.textFaint },
    numberText: {
      ...theme.typography.caption,
      color: theme.color.textSecondary,
    },
    stepBody: { flex: 1 },
    stepTitle: {
      ...theme.typography.listTitle,
      color: theme.color.text,
    },
    stepText: {
      marginTop: 3,
      ...theme.typography.description,
      color: theme.color.textMuted,
    },
    /*
    等宽文本用当前主题色（accent 决定的 primary）。
    这一页的等宽内容只有两类：下载地址与服务器地址 —— 都是要用户照着敲的，
    灰字和正文混在一起会看漏；主题色把它们从句子中间提出来。
  */
    mono: {
      ...theme.typography.code,
      color: theme.color.primary,
    },
    monoStrong: {
      ...theme.typography.code,
      color: theme.color.primary,
    },

    statusBar: {
      flexDirection: 'row',
      alignItems: 'center',
      gap: theme.space.sm + 1,
      marginTop: theme.space.md,
      paddingVertical: theme.space.gap,
      paddingHorizontal: theme.space.gap + 2,
      borderRadius: theme.radius.lg,
      borderWidth: theme.hairline,
      borderColor: theme.color.warning,
      backgroundColor: theme.color.warningBg,
    },
    pulseDot: {
      width: 9,
      height: 9,
      borderRadius: theme.radius.pill,
      backgroundColor: theme.color.warning,
    },
    statusText: {
      flex: 1,
      ...theme.typography.description,
      color: theme.color.warning,
    },
    statusCount: {
      ...theme.typography.caption,
      color: theme.color.warning,
    },

    footer: {
      alignItems: 'center',
      paddingHorizontal: theme.space.lg - 2,
      paddingTop: theme.space.md + 4,
    },
    /** 底部一行说明：告诉用户「不用手动刷新」，否则会有人反复下拉找刷新入口 */
    footerHint: {
      ...theme.typography.description,
      color: theme.color.textFaint,
      textAlign: 'center',
    },
  });

export default NoDeviceScreen;
