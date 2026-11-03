/**
 * [INPUT]: 依赖 store/ui 的外观偏好、palettes 的主题色与主题 token、ScreenHeader、SettingsSection。
 * [OUTPUT]: 外观与主题页：外观三选 + 主题色九选 + 细节开关；iOS 隐藏震动反馈。
 * [POS]: 设置页「外观与主题」的下钻页。
 * [PROTOCOL]: 写入只调 setThemeMode / setAccent / setMotionReduced / setHaptics；
 *             这两个开关都属于「手感」偏好，和外观放在同一页，设置页只留入口。
 *             不做显示比例（RN 没有全局字号缩放），见 docs/UI-REFACTOR-PLAN.md §P8。
 */

import React, { useRef } from 'react';
import {
  Animated,
  StyleSheet,
  Switch,
  Text,
  View,
} from 'react-native';
import { HapticPressable } from '../ui/HapticPressable';

import {
  ScreenNav,
  ScreenTitle,
} from '../components/ScreenHeader';
import { SettingsSection } from '../components/SettingsSection';
import {
  setAccent,
  setDisplayScale,
  setHaptics,
  setMotionReduced,
  setThemeMode,
  useUI,
} from '../store/ui';
import { haptic, supportsHaptics } from '../lib/haptics';
import { ACCENTS, darkPalette, lightPalette, type AccentName } from '../ui/palettes';
import { DISPLAY_SCALES, displayScaleLabel } from '../ui/scale';
import type { Theme } from '../ui/theme';
import { useStyles, useTheme, type ThemeMode } from '../ui/ThemeProvider';
import { useSafeAreaInsets } from 'react-native-safe-area-context';

/** 外观三选。顺序照原型：跟随系统 → 浅色 → 深色。 */
const MODES: { key: ThemeMode; label: string }[] = [
  { key: 'follow', label: '跟随系统' },
  { key: 'light', label: '浅色' },
  { key: 'dark', label: '深色' },
];

/** 主题色展示顺序与 palettes 的声明顺序一致，墨色在最前。 */
export const ACCENT_ORDER = Object.keys(ACCENTS) as AccentName[];

/** 外观模式的中文名；设置页与外观页共用这一份映射。 */
export function themeModeLabel(mode: ThemeMode): string {
  switch (mode) {
    case 'light':
      return '浅色';
    case 'dark':
      return '深色';
    default:
      return '跟随系统';
  }
}

/** 主题色中文名，直接取 palettes 里的 name。 */
export function accentLabel(accent: AccentName): string {
  return ACCENTS[accent].name;
}

/** 设置页「外观与主题」右侧的当前值，例如「深色 · 墨色」。 */
export function appearanceSummary(mode: ThemeMode, accent: AccentName): string {
  return `${themeModeLabel(mode)} · ${accentLabel(accent)}`;
}

/**
 * 三选里的小缩略图。
 *
 * 原型用一张仿界面缩略代替文字标签：一条顶栏 + 一块内容区，
 * 三种模式各用自己的底色。「跟随系统」左深右浅——一半跟系统走，
 * 这比写「跟随系统」四个字更快被人认出来。
 */
function ModeThumbnail({ mode }: { mode: ThemeMode }): React.JSX.Element {
  const styles = useStyles(makeStyles);
  const halves: ThemeMode[] =
    mode === 'follow' ? ['dark', 'light'] : [mode, mode];
  return (
    <View style={styles.thumb}>
      {halves.map((half, index) => {
        const palette = half === 'dark' ? darkPalette : lightPalette;
        return (
          <View
            key={`${half}-${index}`}
            style={[styles.thumbHalf, { backgroundColor: palette.bg }]}
          >
            <View style={[styles.thumbBar, { backgroundColor: palette.textFaint }]} />
            <View
              style={[styles.thumbBlock, { backgroundColor: palette.bgSubtle }]}
            />
          </View>
        );
      })}
    </View>
  );
}

export interface AppearanceScreenProps {
  onBack(): void;
}

export function AppearanceScreen({
  onBack,
}: AppearanceScreenProps): React.JSX.Element {
  const theme = useTheme();
  const styles = useStyles(makeStyles);
  const insets = useSafeAreaInsets();
  /** 页头的折叠动画由它驱动 */
  const scrollY = useRef(new Animated.Value(0)).current;
  const ui = useUI();

  return (
    <View style={styles.screen}>
      <Animated.ScrollView
        onScroll={Animated.event(
          [{ nativeEvent: { contentOffset: { y: scrollY } } }],
          { useNativeDriver: true },
        )}
        scrollEventThrottle={16}
        contentContainerStyle={[
          styles.body,
          {
            paddingTop: theme.navHeight + theme.titleBlock + insets.top,
            paddingBottom: theme.space.xl,
          },
        ]}
        showsVerticalScrollIndicator={false}
      >

        <SettingsSection
          label="外观"
          value={`当前：${themeModeLabel(ui.themeMode)}`}
          testID="appearance-section-mode"
          padded
        >
          <View style={styles.modes}>
            {MODES.map(item => {
              const active = ui.themeMode === item.key;
              return (
                <HapticPressable
                  key={item.key}
                  testID={`appearance-mode-${item.key}`}
                  accessibilityRole="button"
                  accessibilityLabel={item.label}
                  accessibilityState={{ selected: active }}
                  onPress={() => setThemeMode(item.key)}
                  style={({ pressed }) => [
                    styles.mode,
                    pressed && styles.pressed,
                  ]}
                >
                  <View
                    testID={`appearance-mode-frame-${item.key}`}
                    style={[styles.modeFrame, active && styles.modeFrameActive]}
                  >
                    <ModeThumbnail mode={item.key} />
                  </View>
                  <Text
                    style={[styles.modeText, active && styles.modeTextActive]}
                  >
                    {item.label}
                  </Text>
                </HapticPressable>
              );
            })}
          </View>
        </SettingsSection>

        <SettingsSection
          label="显示比例"
          value={`当前：${displayScaleLabel(ui.displayScale)}`}
          testID="appearance-section-scale"
          padded
        >
          {/*
            三档是整体缩放，不是系统字体大小：按钮、间距、图标一起变。
            100% 就是改造前的界面，默认停在 85%（大屏手机上一屏能多读两行）。
          */}
          <View style={styles.scales}>
            {DISPLAY_SCALES.map(item => {
              const active = ui.displayScale === item.key;
              return (
                <HapticPressable
                  key={item.key}
                  testID={`appearance-scale-${item.key}`}
                  accessibilityRole="button"
                  accessibilityLabel={`显示比例 ${item.label}`}
                  accessibilityState={{ selected: active }}
                  onPress={() => setDisplayScale(item.key)}
                  style={({ pressed }) => [
                    styles.scale,
                    active && styles.scaleActive,
                    pressed && styles.pressed,
                  ]}
                >
                  <Text style={[styles.scaleText, active && styles.scaleTextActive]}>
                    {item.label}
                  </Text>
                </HapticPressable>
              );
            })}
          </View>
        </SettingsSection>

        <SettingsSection
          label="主题色"
          value={accentLabel(ui.accent)}
          testID="appearance-section-accent"
          padded
        >
          {/* 固定五列：九色排成 5 + 4 两行，无需横向滚动 */}
          <View style={styles.accents}>
            {ACCENT_ORDER.map(key => {
              const active = ui.accent === key;
              return (
                <HapticPressable
                  key={key}
                  testID={`appearance-accent-${key}`}
                  accessibilityRole="button"
                  accessibilityLabel={`主题色 ${ACCENTS[key].name}`}
                  accessibilityState={{ selected: active }}
                  onPress={() => setAccent(key)}
                  style={({ pressed }) => [
                    styles.accent,
                    pressed && styles.pressed,
                  ]}
                >
                  <View
                    testID={`appearance-accent-ring-${key}`}
                    style={[
                      styles.accentRing,
                      active && styles.accentRingActive,
                    ]}
                  >
                    <View
                      style={[
                        styles.accentDot,
                        { backgroundColor: ACCENTS[key].dark },
                      ]}
                    />
                  </View>
                  <Text
                    style={[
                      styles.accentName,
                      active && styles.accentNameActive,
                    ]}
                  >
                    {ACCENTS[key].name}
                  </Text>
                </HapticPressable>
              );
            })}
          </View>
        </SettingsSection>

        <SettingsSection label="细节" testID="appearance-section-detail">
          <View style={styles.row}>
            <View style={styles.rowBody}>
              <Text style={styles.rowTitle}>精简动效</Text>
              <Text style={styles.rowDesc}>
                思考与工具调用的展开动画改为直接切换
              </Text>
            </View>
            <Switch
              testID="appearance-motion-reduced"
              accessibilityLabel="精简动效"
              value={ui.motionReduced}
              onValueChange={setMotionReduced}
              trackColor={{
                false: theme.color.switchTrack,
                true: theme.color.primary,
              }}
              // 开态轨道是主题色，滑块要用反白才能压得住；关态滑块比轨道更亮
              thumbColor={
                ui.motionReduced
                  ? theme.color.primaryForeground
                  : theme.color.switchThumb
              }
              ios_backgroundColor={theme.color.switchTrack}
            />
          </View>
          {supportsHaptics() && (
            <View style={[styles.row, styles.rowDivider]}>
              <View style={styles.rowBody}>
                <Text style={styles.rowTitle}>震动反馈</Text>
                <Text style={styles.rowDesc}>
                  长按、多选、发送等动作的触觉提示
                </Text>
              </View>
              <Switch
                testID="appearance-haptics"
                accessibilityLabel="震动反馈"
                value={ui.haptics}
                onValueChange={next => {
                  /*
                    关掉时不该再震一下「已关闭」，只在打开的那一下给反馈；
                    先写偏好再震，震感和开关状态同一帧到位。
                  */
                  setHaptics(next);
                  if (next) haptic('light');
                }}
                trackColor={{
                  false: theme.color.switchTrack,
                  true: theme.color.primary,
                }}
                thumbColor={
                  ui.haptics
                    ? theme.color.primaryForeground
                    : theme.color.switchThumb
                }
                ios_backgroundColor={theme.color.switchTrack}
              />
            </View>
          )}
        </SettingsSection>

        <Text style={styles.foot}>
          外观偏好保存在本机；桌面端与手机端可各自独立设置。
        </Text>
      </Animated.ScrollView>

      <ScreenTitle title="外观与主题" scrollY={scrollY} />

      <ScreenNav
        backTestID="appearance-back"
        onBack={onBack}
        scrollY={scrollY}
      />
    </View>
  );
}

const makeStyles = (theme: Theme) =>
  StyleSheet.create({
    screen: { flex: 1, backgroundColor: theme.color.bg },
    body: { },

    /* 外观三选：缩略图 + 下方标签，选中项描一圈主题色 */
    modes: { flexDirection: 'row', gap: theme.space.gap },
    mode: { flex: 1, alignItems: 'center', gap: 6, minWidth: 0 },
    modeFrame: {
      alignSelf: 'stretch',
      borderRadius: theme.radius.md,
      // 鸿蒙初始透明边框可能显示为黑色；未选中不画边框，用内距补齐尺寸。
      borderWidth: 0,
      padding: 3.5,
    },
    modeFrameActive: { borderWidth: 1.5, borderColor: theme.color.primary, padding: 2 },
    thumb: {
      flexDirection: 'row',
      height: 52,
      borderRadius: theme.radius.sm,
      overflow: 'hidden',
      // 浅色缩略图与卡片底几乎同色，靠一圈极淡描边才看得出边界
      borderWidth: StyleSheet.hairlineWidth,
      borderColor: theme.color.border,
    },
    thumbHalf: { flex: 1, padding: 6, gap: 4 },
    thumbBar: { height: 3, width: '45%', borderRadius: 2, opacity: 0.7 },
    thumbBlock: { flex: 1, borderRadius: 4 },
    modeText: { fontSize: theme.font.micro, color: theme.color.textMuted },
    modeTextActive: {
      color: theme.color.text,
      fontWeight: theme.weight.medium,
    },

    /* 显示比例：三等分，选中档用主题色描边 + 实底 */
    scales: { flexDirection: 'row', gap: theme.space.sm },
    scale: {
      flex: 1,
      alignItems: 'center',
      justifyContent: 'center',
      paddingVertical: theme.space.gap,
      borderRadius: theme.radius.md,
      backgroundColor: theme.color.bgSubtle,
      borderWidth: theme.hairline,
      borderColor: theme.color.border,
    },
    scaleActive: {
      backgroundColor: theme.color.selected,
      borderColor: theme.color.primary,
    },
    scaleText: {
      fontSize: theme.font.rowTitle,
      fontWeight: theme.weight.medium,
      color: theme.color.textSecondary,
    },
    scaleTextActive: { color: theme.color.text },

    /* 主题色：五列网格 */
    accents: { flexDirection: 'row', flexWrap: 'wrap', rowGap: theme.space.gap },
    accent: {
      width: '20%',
      alignItems: 'center',
      gap: theme.space.xs,
    },
    accentRing: {
      width: 38,
      height: 38,
      borderRadius: theme.radius.pill,
      alignItems: 'center',
      justifyContent: 'center',
      borderWidth: 0,
    },
    accentRingActive: { borderWidth: 1.5, borderColor: theme.color.primary },
    accentDot: { width: 24, height: 24, borderRadius: theme.radius.pill },
    accentName: { fontSize: theme.font.micro, color: theme.color.textFaint },
    accentNameActive: {
      color: theme.color.text,
      fontWeight: theme.weight.medium,
    },

    /* 细节：卡片内一行 */
    row: {
      flexDirection: 'row',
      alignItems: 'center',
      gap: theme.space.gap,
      paddingHorizontal: theme.space.gap,
      paddingVertical: theme.space.gap,
    },
    rowBody: { flex: 1, minWidth: 0 },
    rowDivider: {
      // 同一张卡里的两行之间一条 hairline，与设置页的分组行同一套分隔
      borderTopWidth: StyleSheet.hairlineWidth,
      borderTopColor: theme.color.border,
    },
    rowTitle: {
      fontSize: theme.font.rowTitle,
      fontWeight: theme.weight.medium,
      color: theme.color.text,
    },
    rowDesc: {
      marginTop: 2,
      fontSize: theme.font.micro,
      lineHeight: theme.lineHeight.caption - 3,
      color: theme.color.textMuted,
    },

    foot: {
      marginTop: theme.space.lg,
      paddingHorizontal: theme.space.md,
      fontSize: theme.font.micro,
      lineHeight: theme.lineHeight.caption,
      color: theme.color.textFaint,
    },

    pressed: { opacity: 0.7 },
  });

export default AppearanceScreen;
