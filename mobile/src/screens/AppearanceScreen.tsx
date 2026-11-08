/** Local appearance preferences composed with HeroUI settings controls. */
import React, { useState } from 'react';
import { Image, StyleSheet, Text, View } from 'react-native';
import { SettingsButton } from '../ui/settings/controls';
import { Slider } from 'heroui-native/slider';
import { SettingsSection } from '../ui/settings/SettingsSection';
import { SettingsPage } from '../ui/settings/SettingsPage';
import {
  setAccent,
  setChatBackground,
  setChatBackgroundOpacity,
  setDisplayScale,
  setThemeMode,
  useUI,
} from '../store/ui';
import { fileTransferSupported, pickImage } from '../native/file-transfer';
import {
  ACCENTS,
  darkPalette,
  lightPalette,
  type AccentName,
} from '../ui/palettes';
import { DISPLAY_SCALES, displayScaleLabel } from '../ui/scale';
import type { Theme } from '../ui/theme';
import { useStyles, useTheme, type ThemeMode } from '../ui/ThemeProvider';
const MODES: { key: ThemeMode; label: string }[] = [
  { key: 'follow', label: '跟随系统' },
  { key: 'light', label: '浅色' },
  { key: 'dark', label: '深色' },
];
export const ACCENT_ORDER: readonly AccentName[] = [
  'ink',
  'clay',
  'teal',
  'blue',
  'indigo',
  'violet',
  'pink',
  'amber',
];
export function themeModeLabel(mode: ThemeMode): string {
  return MODES.find(x => x.key === mode)?.label || '跟随系统';
}
export function accentLabel(accent: AccentName): string {
  return ACCENTS[accent].name;
}
export function appearanceSummary(mode: ThemeMode, accent: AccentName): string {
  return `${themeModeLabel(mode)} · ${accentLabel(accent)}`;
}
export interface AppearanceScreenProps {
  onBack(): void;
}
/** Decorative previews retain the original split/light/dark appearance selector. */
function ModeThumbnail({ mode }: { mode: ThemeMode }) {
  const styles = useStyles(makeStyles);
  const halves: ThemeMode[] =
    mode === 'follow' ? ['dark', 'light'] : [mode, mode];
  return (
    <View style={styles.thumb}>
      {halves.map((half, index) => {
        const palette = half === 'dark' ? darkPalette : lightPalette;
        return (
          <View
            key={index}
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
export function AppearanceScreen({ onBack }: AppearanceScreenProps) {
  const theme = useTheme();
  const styles = useStyles(makeStyles);
  const ui = useUI();
  const backgroundPercent = Math.round(ui.chatBackgroundOpacity * 100);
  const [picking, setPicking] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const choose = async () => {
    if (picking) return;
    setPicking(true);
    setError(null);
    try {
      const image = await pickImage();
      if (image) setChatBackground(image.uri);
    } catch (e) {
      setError(e instanceof Error ? e.message : '无法读取图片');
    } finally {
      setPicking(false);
    }
  };
  return (
    <SettingsPage
      title="外观与显示"
      onBack={onBack}
      backTestID="appearance-back"
    >
      <SettingsSection label="明暗模式" testID="appearance-section-mode" padded>
        <View style={styles.choices}>
          {MODES.map(x => (
            <SettingsButton
              key={x.key}
              variant="ghost"
              testID={`appearance-mode-${x.key}`}
              accessibilityLabel={x.label}
              accessibilityState={{ selected: ui.themeMode === x.key }}
              onPress={() => setThemeMode(x.key)}
              style={[
                styles.modeChoice,
                ui.themeMode === x.key && styles.selected,
              ]}
            >
              <View
                testID={`appearance-mode-frame-${x.key}`}
                style={styles.modeFrame}
              >
                <ModeThumbnail mode={x.key} />
              </View>
              <SettingsButton.Label
                style={[
                  styles.modeText,
                  ui.themeMode === x.key && styles.modeTextActive,
                ]}
              >
                {x.label}
              </SettingsButton.Label>
            </SettingsButton>
          ))}
        </View>
      </SettingsSection>
      <SettingsSection
        label="主题色"
        value={accentLabel(ui.accent)}
        testID="appearance-section-accent"
        padded
      >
        <View style={styles.colors}>
          {ACCENT_ORDER.map(key => (
            <SettingsButton
              key={key}
              variant="ghost"
              testID={`appearance-accent-${key}`}
              accessibilityLabel={`主题色 ${ACCENTS[key].name}`}
              accessibilityState={{
                selected: ui.accent === key,
              }}
              onPress={() => setAccent(key)}
              style={[
                styles.swatchButton,
                ui.accent === key && styles.selected,
              ]}
            >
              <View
                style={[
                  styles.swatch,
                  { backgroundColor: ACCENTS[key][theme.mode] },
                ]}
              />
              <SettingsButton.Label>{ACCENTS[key].name}</SettingsButton.Label>
            </SettingsButton>
          ))}
        </View>
      </SettingsSection>
      <SettingsSection label="自定义背景" padded>
        {ui.chatBackground ? (
          <View style={styles.backgroundPreview}>
            <Image
              testID="appearance-background-preview"
              source={{ uri: ui.chatBackground }}
              style={[styles.background, { opacity: ui.chatBackgroundOpacity }]}
              resizeMode="cover"
            />
          </View>
        ) : (
          <Text style={styles.muted}>尚未设置背景</Text>
        )}
        <View style={styles.actions}>
          <SettingsButton
            variant="secondary"
            disabled={picking || !fileTransferSupported()}
            onPress={() => choose()}
          >
            <SettingsButton.Label>
              {picking ? '正在选择…' : '选择图片'}
            </SettingsButton.Label>
          </SettingsButton>
          {ui.chatBackground ? (
            <SettingsButton
              variant="ghost"
              onPress={() => setChatBackground(null)}
            >
              <SettingsButton.Label>移除背景</SettingsButton.Label>
            </SettingsButton>
          ) : null}
        </View>
        <View style={styles.backgroundControl}>
          <View style={styles.backgroundLabel}>
            <Text style={styles.label}>背景浓度</Text>
            <Text style={styles.muted}>{backgroundPercent}%</Text>
          </View>
          <Slider
            testID="appearance-background-opacity"
            value={backgroundPercent}
            minValue={10}
            maxValue={50}
            step={1}
            isDisabled={!ui.chatBackground}
            onChange={value =>
              setChatBackgroundOpacity(
                (Array.isArray(value) ? value[0] : value) / 100,
              )
            }
          >
            <Slider.Track style={styles.sliderTrack}>
              <Slider.Fill style={styles.sliderTrack} />
              <Slider.Thumb
                style={styles.sliderThumb}
                styles={{ thumbKnob: styles.sliderTrack }}
                accessibilityLabel="背景浓度"
                accessibilityRole="adjustable"
                accessibilityValue={{
                  min: 10,
                  max: 50,
                  now: backgroundPercent,
                  text: `${backgroundPercent}%`,
                }}
                accessibilityActions={[
                  { name: 'increment' },
                  { name: 'decrement' },
                ]}
                onAccessibilityAction={event => {
                  if (!ui.chatBackground) return;
                  setChatBackgroundOpacity(
                    (backgroundPercent +
                      (event.nativeEvent.actionName === 'increment' ? 1 : -1)) /
                      100,
                  );
                }}
              />
            </Slider.Track>
          </Slider>
          <View style={styles.backgroundLabel}>
            <Text style={styles.muted}>10%</Text>
            <Text style={styles.muted}>50%</Text>
          </View>
        </View>
        {!fileTransferSupported() ? (
          <Text style={styles.muted}>当前平台暂不支持选择图片。</Text>
        ) : null}
        {error ? (
          <Text accessibilityRole="alert" style={styles.muted}>
            {error}
          </Text>
        ) : null}
      </SettingsSection>
      <SettingsSection
        label="显示比例"
        value={displayScaleLabel(ui.displayScale)}
        testID="appearance-section-scale"
        padded
      >
        <View style={styles.choices}>
          {DISPLAY_SCALES.map(x => (
            <SettingsButton
              key={x.key}
              variant={ui.displayScale === x.key ? 'primary' : 'secondary'}
              testID={`appearance-scale-${x.key}`}
              accessibilityLabel={`显示比例 ${x.label}`}
              accessibilityState={{ selected: ui.displayScale === x.key }}
              onPress={() => setDisplayScale(x.key)}
              style={styles.choice}
            >
              <SettingsButton.Label>{x.label}</SettingsButton.Label>
            </SettingsButton>
          ))}
        </View>
      </SettingsSection>
      <Text style={styles.note}>
        外观偏好仅在这台手机上使用。背景应用于对话与新对话页面。
      </Text>
    </SettingsPage>
  );
}
const makeStyles = (t: Theme) =>
  StyleSheet.create({
    choices: { flexDirection: 'row', gap: t.space.sm },
    choice: { flex: 1, minWidth: 0, paddingHorizontal: t.space.xs },
    modeChoice: {
      flex: 1,
      minWidth: 0,
      height: 'auto',
      flexDirection: 'column',
      alignItems: 'stretch',
      paddingHorizontal: 0,
      paddingVertical: 0,
      paddingBottom: t.space.xs,
      gap: 6,
    },
    modeFrame: {
      alignSelf: 'stretch',
      borderRadius: t.radius.lg,
      borderWidth: 0,
      padding: 3.5,
    },
    thumb: {
      flexDirection: 'row',
      height: 74 * t.scale,
      borderRadius: t.radius.lg / 2,
      overflow: 'hidden',
      borderWidth: StyleSheet.hairlineWidth,
      borderColor: t.color.border,
    },
    thumbHalf: { flex: 1, padding: 8, gap: 6 },
    thumbBar: { height: 3, width: '45%', borderRadius: 2, opacity: 0.7 },
    thumbBlock: { flex: 1, borderRadius: 4 },
    modeText: {
      ...t.typography.description,
      color: t.color.textMuted,
      textAlign: 'center',
    },
    modeTextActive: { color: t.color.text, ...t.typography.emphasis },
    colors: {
      flexDirection: 'row',
      flexWrap: 'wrap',
      rowGap: t.space.sm,
    },
    swatchButton: {
      width: '25%',
      minWidth: 0,
      paddingHorizontal: 0,
      flexDirection: 'column',
      gap: t.space.xs,
      minHeight: 70,
    },
    swatch: { width: 28, height: 28, borderRadius: 14 },
    selected: { backgroundColor: t.color.selected },
    actions: { flexDirection: 'row', gap: t.space.sm, marginTop: t.space.sm },
    background: { width: '100%', height: 100, borderRadius: t.radius.md },
    backgroundPreview: {
      backgroundColor: t.color.bg,
      borderRadius: t.radius.md,
      overflow: 'hidden',
    },
    backgroundControl: { marginTop: t.space.md, gap: t.space.sm },
    sliderTrack: { borderRadius: t.radius.pill },
    sliderThumb: { borderRadius: t.radius.pill },
    backgroundLabel: {
      flexDirection: 'row',
      justifyContent: 'space-between',
      alignItems: 'center',
    },
    label: { ...t.typography.listTitle, color: t.color.text },
    muted: { ...t.typography.description, color: t.color.textMuted },
    note: {
      margin: t.gutter,
      ...t.typography.description,
      color: t.color.textMuted,
    },
  });
export default AppearanceScreen;
