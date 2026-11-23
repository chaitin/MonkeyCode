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
  accentName,
  darkPalette,
  lightPalette,
  type AccentName,
} from '../ui/palettes';
import { DISPLAY_SCALES, displayScaleLabel } from '../ui/scale';
import type { Theme } from '../ui/theme';
import { t } from '../i18n';
import { useStyles, useTheme, type ThemeMode } from '../ui/ThemeProvider';
import { OEM } from '../oem';
/** 模式与标题用取值函数：常量表的 label 会在模块加载时就定下来，切语言不跟着变。 */
const MODES: { key: ThemeMode; label: () => string }[] = [
  { key: 'follow', label: () => t('appearance.followSystem') },
  { key: 'light', label: () => t('appearance.light') },
  { key: 'dark', label: () => t('appearance.dark') },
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
  return MODES.find(x => x.key === mode)?.label() ?? t('appearance.followSystem');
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
      setError(
        e instanceof Error ? e.message : t('appearance.imageUnreadable'),
      );
    } finally {
      setPicking(false);
    }
  };
  return (
    <SettingsPage
      title={t('appearance.title')}
      onBack={onBack}
      backTestID="appearance-back"
    >
      <SettingsSection
        label={t('appearance.mode')}
        testID="appearance-section-mode"
        padded
      >
        <View style={styles.choices}>
          {MODES.map(x => (
            <SettingsButton
              key={x.key}
              variant="ghost"
              testID={`appearance-mode-${x.key}`}
              accessibilityLabel={x.label()}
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
                {x.label()}
              </SettingsButton.Label>
            </SettingsButton>
          ))}
        </View>
      </SettingsSection>
      <SettingsSection
        label={t('appearance.accent')}
        testID="appearance-section-accent"
        padded
      >
        {OEM.allowUserAccent ? null : (
          <Text style={styles.muted} testID="appearance-accent-locked">
            {t('appearance.managedByOrg', { name: OEM.names['zh-CN'] })}
          </Text>
        )}
        <View style={styles.colors}>
          {ACCENT_ORDER.map(key => (
            <SettingsButton
              key={key}
              variant="ghost"
              testID={`appearance-accent-${key}`}
              accessibilityLabel={`${t('appearance.accent')} ${accentName(key)}`}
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
            </SettingsButton>
          ))}
        </View>
      </SettingsSection>
      {OEM.allowUserBackground ? (
      <SettingsSection label={t('appearance.customBackground')} padded>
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
          <Text style={styles.muted}>{t('appearance.noBackground')}</Text>
        )}
        <View style={styles.actions}>
          <SettingsButton
            variant="secondary"
            disabled={picking || !fileTransferSupported()}
            onPress={() => choose()}
          >
            <SettingsButton.Label>
              {picking ? t('appearance.picking') : t('appearance.pickImage')}
            </SettingsButton.Label>
          </SettingsButton>
          {ui.chatBackground ? (
            <SettingsButton
              variant="ghost"
              onPress={() => setChatBackground(null)}
            >
              <SettingsButton.Label>
                {t('appearance.removeBackground')}
              </SettingsButton.Label>
            </SettingsButton>
          ) : null}
        </View>
        <View style={styles.backgroundControl}>
          <View style={styles.backgroundLabel}>
            <Text style={styles.label}>{t('appearance.backgroundOpacity')}</Text>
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
                accessibilityLabel={t('appearance.backgroundOpacity')}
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
          <Text style={styles.muted}>{t('appearance.noImagePick')}</Text>
        ) : null}
        {error ? (
          <Text accessibilityRole="alert" style={styles.muted}>
            {error}
          </Text>
        ) : null}
      </SettingsSection>
      ) : null}
      <SettingsSection
        label={t('appearance.scale')}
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
              accessibilityLabel={`${t('appearance.scale')} ${x.label()}`}
              accessibilityState={{ selected: ui.displayScale === x.key }}
              onPress={() => setDisplayScale(x.key)}
              style={styles.choice}
            >
              <SettingsButton.Label>{x.label()}</SettingsButton.Label>
            </SettingsButton>
          ))}
        </View>
      </SettingsSection>
      <Text style={styles.note}>
        {t('vx.appearanceNote')}
      </Text>
    </SettingsPage>
  );
}
const makeStyles = (theme: Theme) =>
  StyleSheet.create({
    choices: { flexDirection: 'row', gap: theme.space.sm },
    choice: { flex: 1, minWidth: 0, paddingHorizontal: theme.space.xs },
    modeChoice: {
      flex: 1,
      minWidth: 0,
      height: 'auto',
      flexDirection: 'column',
      alignItems: 'stretch',
      paddingHorizontal: 0,
      paddingVertical: 0,
      paddingBottom: theme.space.xs,
      gap: 6,
    },
    modeFrame: {
      alignSelf: 'stretch',
      borderRadius: theme.radius.lg,
      borderWidth: 0,
      padding: 3.5,
    },
    thumb: {
      flexDirection: 'row',
      height: 74 * theme.scale,
      borderRadius: theme.radius.lg / 2,
      overflow: 'hidden',
      borderWidth: StyleSheet.hairlineWidth,
      borderColor: theme.color.border,
    },
    thumbHalf: { flex: 1, padding: 8, gap: 6 },
    thumbBar: { height: 3, width: '45%', borderRadius: 2, opacity: 0.7 },
    thumbBlock: { flex: 1, borderRadius: 4 },
    modeText: {
      ...theme.typography.description,
      color: theme.color.textMuted,
      textAlign: 'center',
    },
    modeTextActive: { color: theme.color.text, ...theme.typography.emphasis },
    colors: {
      flexDirection: 'row',
      flexWrap: 'wrap',
      rowGap: theme.space.xs,
    },
    swatchButton: {
      width: '25%',
      minWidth: 0,
      paddingHorizontal: 0,
      // 只剩色块时居中就行，不再预留文字行的高度。
      alignItems: 'center',
      justifyContent: 'center',
      minHeight: 52,
    },
    // 直径比之前大一点：去掉文字后色块就是唯一视觉信息，太小不好认。
    swatch: { width: 32, height: 32, borderRadius: 16 },
    selected: { backgroundColor: theme.color.selected },
    actions: {
      flexDirection: 'row',
      gap: theme.space.sm,
      marginTop: theme.space.sm,
    },
    background: { width: '100%', height: 100, borderRadius: theme.radius.md },
    backgroundPreview: {
      backgroundColor: theme.color.bg,
      borderRadius: theme.radius.md,
      overflow: 'hidden',
    },
    backgroundControl: { marginTop: theme.space.md, gap: theme.space.sm },
    sliderTrack: { borderRadius: theme.radius.pill },
    sliderThumb: { borderRadius: theme.radius.pill },
    backgroundLabel: {
      flexDirection: 'row',
      justifyContent: 'space-between',
      alignItems: 'center',
    },
    label: { ...theme.typography.listTitle, color: theme.color.text },
    muted: { ...theme.typography.description, color: theme.color.textMuted },
    note: {
      margin: theme.gutter,
      ...theme.typography.description,
      color: theme.color.textMuted,
    },
  });
export default AppearanceScreen;
