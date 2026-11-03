/**
 * [INPUT]: 依赖主题 token、Avatar、Icon、store/ui 的外观偏好与当前登录会话。
 * [OUTPUT]: 设置页：无卡片的账号区 + 偏好 / 关于两组卡片 + 账号操作卡。
 * [POS]: 底部 tab 的第二页内容区；头部与底部 tab 栏由 App 渲染，不在这里。
 * [PROTOCOL]: 布局对照 .monkeyai 原型 10。外观一行的小字说明可配置项，
 *             右侧色点由 ACCENTS[accent][当前明暗] 给出，色名取自 accentLabel。
 *             震动反馈属于「手感」偏好，不放这里，在外观与主题页的「细节」组。
 */

import React, { useCallback, useEffect, useRef, useState } from 'react';
import {
  Alert,
  Animated,
  type ScrollView,
  StyleSheet,
  Text,
  View,
} from 'react-native';
import { HapticPressable } from '../ui/HapticPressable';

import { Avatar } from '../components/Avatar';
import { APP_VERSION } from '../build';
import { hostKeyOf } from '../lib/accounts';
import { useModelCatalog } from '../store/models';
import { useRoleConfig } from '../store/role';
import { tabScrollY, registerTabScrollToTop, resetHomeScrollY } from '../ui/home-scroll';
import { useUI } from '../store/ui';
import type { AuthSession } from '../types';
import { Icon, type IconName } from '../ui/Icon';
import { dockInset, monoFont, type Theme } from '../ui/theme';
import { useStyles, useTheme } from '../ui/ThemeProvider';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { showToast } from '../ui/toast';
import { accentLabel } from './AppearanceScreen';
import { ACCENTS } from '../ui/palettes';

/*
  身份区头像的边长 = 三行文字的总高度。

  三行分别是「姓名 / 邮箱 / 服务器」，加起来 = 姓名行高 + 上间距 +
  两行字段 + 行间距。这些值在 makeStyles 里都写成了显式 lineHeight，
  所以这个和是确定的，不会因为字体度量不同而让头像比文字高或矮一截。

  之前头像固定 42，比三行文字矮一大截，视觉上头像浮在文字上方、
  与下面两行完全不相干；取齐之后左缘与三行文字等高，读成一块。
*/
const IDENTITY_LINE = 17;
const IDENTITY_AVATAR = 21 + 7 + IDENTITY_LINE * 2 + 5;

export interface SettingsScreenProps {
  session: AuthSession;
  onSignOut(): void | Promise<void>;
  /** 去登录页管理账号（切换 / 新增） */
  onManageAccounts?(): void;
  /** 外观与主题页 */
  onOpenAppearance?(): void;
  /** 模型配置页 */
  onOpenModels?(): void;
  /** 角色配置页（用户与助手的昵称、头像） */
  onOpenRoleConfig?(): void;
}

interface RowProps {
  /** 左侧 26×26 图标块里的图标 */
  icon: IconName;
  label: string;
  /** 标题下方的一行说明；不传时行高收到单行 */
  hint?: string;
  /** 右侧的值；用等宽字体显示 */
  value?: string;
  /** 右侧的色点（十六进制色）；用于外观一行显示当前主题色 */
  swatch?: string;
  /** 色点的无障碍说明，通常传色名，例如「陶土」 */
  swatchLabel?: string;
  chevron?: boolean;
  /** 语义行（退出登录）用 danger 色 */
  danger?: boolean;
  /** 组内第一行不画上分隔线：组本身已经有上边框 */
  first?: boolean;
  testID?: string;
  disabled?: boolean;
  onPress?(): void;
}

/**
 * 设置分组里的一行。
 *
 * 结构照原型 10：26×26 的图标块 + 标题（13/500）+ 可选的说明（10.5/textMuted）
 * + 右侧值或箭头。行高由内容撑开，内边距 10/12 —— 比列表行矮，
 * 因为设置页一行要装两行文字。
 */
function Row({
  icon,
  label,
  hint,
  value,
  swatch,
  swatchLabel,
  chevron = false,
  danger = false,
  first = false,
  testID,
  disabled = false,
  onPress,
}: RowProps): React.JSX.Element {
  const theme = useTheme();
  const styles = useStyles(makeStyles);

  const body = (
    <>
      <View style={[styles.rowIcon, danger && styles.rowIconDanger]}>
        <Icon
          name={icon}
          size={14}
          color={danger ? theme.color.danger : theme.color.textSecondary}
          strokeWidth={1.6}
        />
      </View>
      <View style={styles.rowBody}>
        <Text
          numberOfLines={1}
          style={[styles.rowLabel, danger && styles.rowLabelDanger]}
        >
          {label}
        </Text>
        {hint ? (
          <Text numberOfLines={1} style={styles.rowHint}>
            {hint}
          </Text>
        ) : null}
      </View>
      {value === undefined ? null : (
        <Text numberOfLines={1} style={styles.rowValue}>
          {value}
        </Text>
      )}
      {/*
        右侧色点：外观一行要直接看出当前主题色，只写文字还得逐个对照色名。
        放在箭头左侧、与 value 同一行末位置，其它行不传就不会出现。
      */}
      {swatch === undefined ? null : (
        <View style={styles.rowSwatchGroup}>
          <View
            testID={testID ? `${testID}-swatch` : undefined}
            accessibilityLabel={`当前主题色 ${swatchLabel ?? ''}`.trim()}
            style={[styles.rowSwatch, { backgroundColor: swatch }]}
          />
          {swatchLabel === undefined ? null : (
            <Text
              testID={testID ? `${testID}-swatch-name` : undefined}
              numberOfLines={1}
              style={styles.rowSwatchName}>
              {swatchLabel}
            </Text>
          )}
        </View>
      )}
      {chevron ? (
        <Icon
          name="chevron-right"
          size={13}
          color={theme.color.textFaint}
          strokeWidth={1.6}
        />
      ) : null}
    </>
  );

  // 没有 onPress 的是只读行：不铺按压底色，也不带 button 语义
  if (!onPress) {
    return (
      <View testID={testID} style={[styles.row, !first && styles.rowDivider]}>
        {body}
      </View>
    );
  }

  return (
    <HapticPressable
      accessibilityRole="button"
      accessibilityLabel={hint ? `${label}，${hint}` : label}
      testID={testID}
      disabled={disabled}
      onPress={onPress}
      style={({ pressed }) => [
        styles.row,
        !first && styles.rowDivider,
        pressed && (danger ? styles.rowPressedDanger : styles.rowPressed),
        disabled && styles.rowDisabled,
      ]}
    >
      {body}
    </HapticPressable>
  );
}

/** 一组设置：组名在卡片外，卡片本身装行。 */
function Section({
  label,
  children,
  testID,
}: {
  label: string;
  children: React.ReactNode;
  testID?: string;
}): React.JSX.Element {
  const styles = useStyles(makeStyles);
  return (
    <View testID={testID}>
      <Text style={styles.sectionLabel}>{label}</Text>
      <View style={styles.card}>{children}</View>
    </View>
  );
}

/** 账号区的一行小字段：左标签定宽，右值单行截断。 */
function Field({
  label,
  value,
  mono = false,
}: {
  label: string;
  value: string;
  mono?: boolean;
}): React.JSX.Element {
  const styles = useStyles(makeStyles);
  return (
    <View style={styles.field}>
      <Text style={styles.fieldLabel}>{label}</Text>
      <Text
        numberOfLines={1}
        style={[styles.fieldValue, mono && styles.fieldValueMono]}
      >
        {value}
      </Text>
    </View>
  );
}

export function SettingsScreen({
  session,
  onSignOut,
  onManageAccounts,
  onOpenAppearance,
  onOpenModels,
  onOpenRoleConfig,
}: SettingsScreenProps): React.JSX.Element {
  const theme = useTheme();
  const styles = useStyles(makeStyles);
  const insets = useSafeAreaInsets();
  /** 页头的折叠动画由它驱动（App 层的导航行读同一个值） */
  const scrollY = tabScrollY('settings');

  // 与任务页同一口径：挂载时把共享滚动量归零，别继承上一屏的偏移
  useEffect(() => {
    resetHomeScrollY('settings');
  }, []);

  /** 点当前 tab 时真正滚回顶部；只归零滚动量会让标题浮在内容中间。 */
  const scrollRef = useRef<ScrollView>(null);
  useEffect(
    () =>
      registerTabScrollToTop('settings', () => {
        scrollRef.current?.scrollTo({ y: 0, animated: true });
      }),
    [],
  );
  // 外观当前值来自 store/ui，切主题后这一行要跟着变
  const ui = useUI();
  const [signingOut, setSigningOut] = useState(false);
  /** 模型目录只用来显示「共 N 个」；读不到时显示破折号 */
  const { models, ready } = useModelCatalog();

  const host = hostKeyOf(session.serverUrl) || session.serverUrl;

  /*
    外观一行的说明。
    原来写「浅色 · 墨色强调」——这是当前值，但右侧已经有色点表示主题色，
    同一件事说了两遍。小字改成「可以配什么」，右侧色点表示「现在是什么」。
  */
  const appearanceHint = '外观模式、主题色、显示比例与动效';
  /** 右侧色点：跟随当前明暗取深浅两套色值，否则浅色页上的深色点会看不清 */
  const appearanceSwatch = ACCENTS[ui.accent][theme.mode] ?? ACCENTS[ui.accent].light;

  const confirmSignOut = useCallback(() => {
    if (signingOut) return;
    Alert.alert('退出登录', '退出后需要重新在浏览器中登录。', [
      { text: '取消', style: 'cancel' },
      {
        text: '退出',
        style: 'destructive',
        onPress: () => {
          setSigningOut(true);
          Promise.resolve(onSignOut())
            .finally(() => setSigningOut(false))
            .catch(() => undefined);
        },
      },
    ]);
  }, [onSignOut, signingOut]);

  const roleConfig = useRoleConfig();
  /*
    值里同时体现两个角色：只写助手名会让人以为「角色配置」只配助手。
    两边都没配时显示「默认」，一眼看出还没动过。
  */
  const userName = roleConfig.user?.nickname?.trim();
  const assistantName = roleConfig.assistant?.nickname?.trim();
  const roleName =
    [userName, assistantName].filter(Boolean).join(' / ') || '默认';

  /** 更新检查同样待接入：版本号能显示，检查动作还不能做 */
  const checkUpdate = useCallback(() => showToast('检查更新待接入'), []);
  /** 语言只有简体中文一种，点了给解释而不是装作能切 */
  const openLanguage = useCallback(() => showToast('目前只提供简体中文'), []);

  return (
    <View style={styles.screen}>
      <Animated.ScrollView
        ref={scrollRef}
        onScroll={Animated.event(
          [{ nativeEvent: { contentOffset: { y: scrollY } } }],
          { useNativeDriver: true },
        )}
        scrollEventThrottle={16}
        contentContainerStyle={[
          styles.body,
          { paddingTop: theme.navHeight + theme.titleBlock + insets.top + 12 },
        ]}
      >
        {/* 账号信息：不包卡片，直接铺在页面上 */}
        <View style={styles.account} testID="settings-identity">
          <Avatar
            userName={session.userName}
            avatarUrl={session.avatarUrl}
            size={IDENTITY_AVATAR}
            tone="primary"
          />
          <View style={styles.accountBody}>
            <Text numberOfLines={1} style={styles.name}>
              {session.userName || '未命名账号'}
            </Text>
            <View style={styles.fields}>
              <Field
                label="邮箱"
                value={session.userEmail?.trim() || '未提供'}
                mono
              />
              <Field label="服务器" value={host} mono />
            </View>
          </View>
        </View>

        <Section label="偏好" testID="settings-prefs">
          <Row
            icon="sun"
            label="外观与主题"
            hint={appearanceHint}
            swatch={appearanceSwatch}
            swatchLabel={accentLabel(ui.accent)}
            chevron
            first
            testID="settings-appearance"
            onPress={onOpenAppearance}
          />
          <Row
            icon="sparkle"
            label="模型配置"
            hint="账号可用模型与个人接入"
            value={ready ? `共 ${models.length} 个` : '—'}
            chevron
            testID="settings-models"
            onPress={onOpenModels}
          />
          <Row
            icon="user"
            label="角色配置"
            hint="你和助手的昵称与头像"
            value={roleName}
            chevron
            testID="settings-role-config"
            onPress={onOpenRoleConfig}
          />
        </Section>

        <Section label="关于" testID="settings-about">
          <Row
            icon="download"
            label="版本与更新"
            hint={`当前 v${APP_VERSION}`}
            chevron
            first
            onPress={checkUpdate}
          />
          <Row
            icon="globe"
            label="语言"
            value="简体中文"
            chevron
            onPress={openLanguage}
          />
        </Section>

        {/* 账号操作：切换与退出合并成独立一张卡，与上面几组分开 */}
        <View style={styles.card} testID="settings-actions">
          {onManageAccounts ? (
            <Row
              icon="swap"
              label="切换帐号"
              chevron
              first
              testID="settings-manage-accounts"
              onPress={onManageAccounts}
            />
          ) : null}
          <Row
            icon="logout"
            label="退出登录"
            danger
            first={!onManageAccounts}
            testID="settings-sign-out"
            disabled={signingOut}
            onPress={confirmSignOut}
          />
        </View>
      </Animated.ScrollView>
    </View>
  );
}

const makeStyles = (theme: Theme) =>
  StyleSheet.create({
    screen: { flex: 1, backgroundColor: theme.color.bg },
    body: {
      // 与大标题「设置」同一条左边界；顶部内距由导航行高度决定，见 JSX
      paddingHorizontal: theme.gutter,
      gap: theme.space.gap,
      // 底部胶囊浮在内容之上，最后一行要能完整滚出来
      paddingBottom: dockInset,
    },

    /* 账号区：无卡片，字段逐行展开 */
    account: {
      flexDirection: 'row',
      alignItems: 'flex-start',
      gap: theme.space.gap,
      // 头像贴同一条左边界：容器已经给到 gutter，这里不再缩进
      paddingHorizontal: 0,
      paddingTop: theme.space.xxs,
    },
    accountBody: { flex: 1, minWidth: 0 },
    name: {
      fontSize: 16,
      lineHeight: 21,
      fontWeight: theme.weight.semibold,
      letterSpacing: -0.16,
      color: theme.color.text,
    },
    fields: { marginTop: 7, gap: 5 },
    field: { flexDirection: 'row', alignItems: 'baseline', gap: 10 },
    /*
      字段行高显式写成 IDENTITY_LINE（17）。
      身份区头像的边长由「三行文字总高」算出，行高必须确定，
      否则不同字体回退会算出不同的和，头像与文字的底边就对齐不了。
    */
    fieldLabel: {
      width: 62,
      fontSize: theme.font.meta,
      lineHeight: IDENTITY_LINE,
      color: theme.color.textMuted,
    },
    fieldValue: {
      flex: 1,
      minWidth: 0,
      fontSize: theme.font.tiny,
      lineHeight: IDENTITY_LINE,
      color: theme.color.textSecondary,
    },
    fieldValueMono: {
      fontFamily: monoFont,
      fontSize: theme.font.meta,
      letterSpacing: -0.1,
    },

    /* 分组：整块卡片 + 内部细线，不做每行独立卡 */
    sectionLabel: {
      // 与卡片左边缘对齐
      paddingHorizontal: 0,
      paddingBottom: 6,
      fontSize: 10.5,
      fontWeight: theme.weight.medium,
      letterSpacing: 0.74,
      color: theme.color.textMuted,
    },
    card: {
      backgroundColor: theme.color.card,
      borderRadius: theme.radius.group,
      overflow: 'hidden',
    },

    /* 行：26 图标块 + 标题/说明 + 右侧值/箭头 */
    row: {
      flexDirection: 'row',
      alignItems: 'center',
      gap: 10,
      paddingVertical: 10,
      paddingHorizontal: theme.space.gap,
    },
    rowDivider: {
      borderTopWidth: theme.hairline,
      borderTopColor: theme.color.border,
    },
    rowPressed: { backgroundColor: theme.color.cardPressed },
    rowPressedDanger: { backgroundColor: theme.color.dangerBg },
    rowDisabled: { opacity: 0.5 },
    rowIcon: {
      flexShrink: 0,
      width: 26,
      height: 26,
      borderRadius: 8,
      alignItems: 'center',
      justifyContent: 'center',
      backgroundColor: theme.color.cardPressed,
    },
    rowIconDanger: { backgroundColor: theme.color.dangerBg },
    rowBody: { flex: 1, minWidth: 0 },
    rowLabel: {
      fontSize: theme.font.caption,
      fontWeight: theme.weight.medium,
      letterSpacing: -0.06,
      color: theme.color.text,
    },
    rowLabelDanger: { color: theme.color.danger },
    rowHint: {
      marginTop: 1,
      fontSize: 10.5,
      color: theme.color.textMuted,
    },
    rowValue: {
      flexShrink: 0,
      maxWidth: '44%',
      fontFamily: monoFont,
      fontSize: 10.5,
      letterSpacing: -0.1,
      color: theme.color.textMuted,
    },
    /*
      主题色点 + 色名：紧挨箭头左侧，与右侧值同一行末。
      只画色点还得靠记忆对色名，尤其「陶土」「琥珀」这类名字；色名与色点同组，
      读起来是「一个东西」，不会被当成两个独立的右侧值。
    */
    rowSwatchGroup: {
      flexShrink: 0,
      flexDirection: 'row',
      alignItems: 'center',
      gap: 5,
    },
    /*
      直径按 10.5 号小字的两行行高取 12，描边用 hairline 把浅色主题下的
      白色/浅灰圆点从卡片底色上勾出来，否则「墨色」在浅色页里几乎看不见。
    */
    rowSwatch: {
      width: 12,
      height: 12,
      borderRadius: 6,
      borderWidth: StyleSheet.hairlineWidth,
      borderColor: theme.color.borderStrong,
    },
    rowSwatchName: {
      flexShrink: 0,
      fontFamily: monoFont,
      fontSize: 10.5,
      letterSpacing: -0.1,
      color: theme.color.textMuted,
    },
  });

export default SettingsScreen;
