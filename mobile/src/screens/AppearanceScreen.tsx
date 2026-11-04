/**
 * [INPUT]: 依赖 store/ui 的外观偏好、palettes 的主题色与主题 token、ScreenHeader、SettingsSection。
 * [OUTPUT]: 外观与主题页：外观三选 + 主题色九选 + 细节开关；iOS 隐藏震动反馈。
 * [POS]: 设置页「外观与主题」的下钻页。
 * [PROTOCOL]: 写入只调 setThemeMode / setAccent / setMotionReduced / setHaptics；
 *             这两个开关都属于「手感」偏好，和外观放在同一页，设置页只留入口。
 *             HeroUI 控件同步已有主题、显示比例与动效偏好。
 */

import React from 'react';
import { StyleSheet, Text, View } from 'react-native';
import {
  SettingsPressable,
  SettingsControlField,
} from '../ui/settings/controls';

import { SettingsSection } from '../ui/settings/SettingsSection';
import { SettingsPage } from '../ui/settings/SettingsPage';
import {
  setAccent,
  setDisplayScale,
  setHaptics,
  setMotionReduced,
  setThemeMode,
  useUI,
} from '../store/ui';
import { haptic, supportsHaptics } from '../lib/haptics';
import {
  ACCENTS,
  darkPalette,
  lightPalette,
  type AccentName,
} from '../ui/palettes';
import { DISPLAY_SCALES, displayScaleLabel } from '../ui/scale';
import type { Theme } from '../ui/theme';
import { useStyles, useTheme, type ThemeMode } from '../ui/ThemeProvider';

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
            <View
              style={[styles.thumbBar, { backgroundColor: palette.textFaint }]}
            />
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
  const ui = useUI();

  return (
    <SettingsPage
      title="外观与主题"
      onBack={onBack}
      backTestID="appearance-back"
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
              <SettingsPressable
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
              </SettingsPressable>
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
              <SettingsPressable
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
                <Text
                  style={[styles.scaleText, active && styles.scaleTextActive]}
                >
                  {item.label}
                </Text>
              </SettingsPressable>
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
        {/* 九个主题色以三列网格展示。 */}
        <View style={styles.accents}>
          {ACCENT_ORDER.map(key => {
            const active = ui.accent === key;
            return (
              <SettingsPressable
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
                  style={[styles.accentRing, active && styles.accentRingActive]}
                >
                  <View
                    style={[
                      styles.accentDot,
                      { backgroundColor: ACCENTS[key][theme.mode] },
                    ]}
                  />
                </View>
                <Text
                  style={[styles.accentName, active && styles.accentNameActive]}
                >
                  {ACCENTS[key].name}
                </Text>
              </SettingsPressable>
            );
          })}
        </View>
      </SettingsSection>

      <SettingsSection label="细节" testID="appearance-section-detail">
        <SettingsControlField
          testID="appearance-motion-reduced"
          label="精简动效"
          description="页面切换、输入区收展与过程动画改为直接切换；系统减少动态效果始终优先"
          value={ui.motionReduced}
          onValueChange={setMotionReduced}
          style={styles.row}
        />
        {supportsHaptics() && (
          <SettingsControlField
            testID="appearance-haptics"
            label="震动反馈"
            description="长按、多选、发送等动作的触觉提示"
            value={ui.haptics}
            onValueChange={next => {
              setHaptics(next);
              if (next) haptic('light');
            }}
            style={[styles.row, styles.rowDivider]}
          />
        )}
      </SettingsSection>

      <Text style={styles.foot}>
        外观偏好保存在本机；桌面端与手机端可各自独立设置。
      </Text>
    </SettingsPage>
  );
}

const makeStyles = (theme: Theme) =>
  StyleSheet.create({
    screen: { flex: 1, backgroundColor: theme.color.bg },
    body: {},

    /* 外观三选：缩略图 + 下方标签，选中项描一圈主题色 */
    modes: { flexDirection: 'row', gap: theme.space.gap },
    mode: { flex: 1, alignItems: 'center', gap: 6, minWidth: 0 },
    modeFrame: {
      alignSelf: 'stretch',
      borderRadius: 12 * theme.scale,
      // 鸿蒙初始透明边框可能显示为黑色；未选中不画边框，用内距补齐尺寸。
      borderWidth: 0,
      padding: 3.5,
    },
    modeFrameActive: {
      borderWidth: 1.5,
      borderColor: theme.color.primary,
      padding: 2,
    },
    thumb: {
      flexDirection: 'row',
      height: 74 * theme.scale,
      borderRadius: theme.radius.sm,
      overflow: 'hidden',
      // 浅色缩略图与卡片底几乎同色，靠一圈极淡描边才看得出边界
      borderWidth: StyleSheet.hairlineWidth,
      borderColor: theme.color.border,
    },
    thumbHalf: { flex: 1, padding: 8, gap: 6 },
    thumbBar: { height: 3, width: '45%', borderRadius: 2, opacity: 0.7 },
    thumbBlock: { flex: 1, borderRadius: 4 },
    modeText: {
      ...theme.typography.description,
      color: theme.color.textMuted,
    },
    modeTextActive: {
      color: theme.color.text,
      ...theme.typography.emphasis,
    },

    /* 显示比例：三等分，选中档用主题色描边 + 实底 */
    scales: { flexDirection: 'row', gap: theme.space.sm },
    scale: {
      flex: 1,
      alignItems: 'center',
      justifyContent: 'center',
      paddingVertical: 14 * theme.scale,
      borderRadius: 12 * theme.scale,
      backgroundColor: theme.color.bgSubtle,
      borderWidth: theme.hairline,
      borderColor: theme.color.border,
    },
    scaleActive: {
      backgroundColor: theme.color.selected,
      borderColor: theme.color.primary,
    },
    scaleText: {
      ...theme.typography.label,
      color: theme.color.textSecondary,
    },
    scaleTextActive: { color: theme.color.text },

    /* 主题色：三列网格 */
    accents: {
      flexDirection: 'row',
      flexWrap: 'wrap',
      rowGap: 14 * theme.scale,
    },
    accent: {
      width: '33.333%',
      alignItems: 'center',
      gap: theme.space.xs,
    },
    accentRing: {
      width: 40 * theme.scale,
      height: 40 * theme.scale,
      borderRadius: theme.radius.pill,
      alignItems: 'center',
      justifyContent: 'center',
      borderWidth: 0,
    },
    accentRingActive: { borderWidth: 1.5, borderColor: theme.color.primary },
    accentDot: {
      width: 30 * theme.scale,
      height: 30 * theme.scale,
      borderRadius: theme.radius.pill,
    },
    accentName: {
      ...theme.typography.description,
      color: theme.color.textMuted,
    },
    accentNameActive: {
      color: theme.color.text,
      ...theme.typography.emphasis,
    },

    /* 细节：卡片内一行 */
    row: {
      flexDirection: 'row',
      alignItems: 'center',
      gap: theme.space.gap,
      paddingHorizontal: theme.space.gap,
      paddingVertical: theme.space.md,
    },
    rowBody: { flex: 1, minWidth: 0 },
    rowDivider: {
      // 同一张卡里的两行之间一条 hairline，与设置页的分组行同一套分隔
      borderTopWidth: 0,
      borderTopColor: theme.color.border,
    },
    rowTitle: {
      ...theme.typography.listTitle,
      color: theme.color.text,
    },
    rowDesc: {
      marginTop: 2,
      ...theme.typography.description,
      color: theme.color.textMuted,
    },

    foot: {
      marginTop: 20,
      paddingHorizontal: theme.gutter,
      ...theme.typography.description,
      color: theme.color.textFaint,
    },

    pressed: { opacity: 0.7 },
  });

export default AppearanceScreen;
