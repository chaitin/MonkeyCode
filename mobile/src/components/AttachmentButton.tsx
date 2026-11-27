import React, { useContext, useEffect, useRef } from 'react';
import { Platform, StyleSheet, Text, UIManager, View, requireNativeComponent, type NativeSyntheticEvent, type ViewProps } from 'react-native';
import { openSheet } from '../store/sheets';
import { SafeAreaInsetsContext } from 'react-native-safe-area-context';
import { NATIVE_SHEET_TOP_INSET } from '../ui/sheet-geometry';
import { useReportSheetHeight } from '../ui/sheet-height';
import { AppButton } from '../ui/app-design';
import { HapticPressable } from '../ui/HapticPressable';
import { useTheme } from '../ui/ThemeProvider';
import { Icon } from '../ui/Icon';
import { t } from '../i18n';
import type { AttachmentSource } from '../upload/attachments';

type Props = Omit<React.ComponentProps<typeof AppButton>, 'onPress'> & {
  onChoose(source: AttachmentSource): void | Promise<void>;
};

const NativeMenu = (Platform.OS === 'ios' || Platform.OS === 'android') && UIManager.hasViewManagerConfig('MonkeyAttachmentMenu')
  ? requireNativeComponent<ViewProps & {
      fileLabel: string;
      imageLabel: string;
      surfaceColor?: string;
      textColor?: string;
      accentColor?: string;
      darkMode?: boolean;
      onPickSource(e: NativeSyntheticEvent<{ source: AttachmentSource }>): void;
    }>('MonkeyAttachmentMenu')
  : null;

export function AttachmentButton({ onChoose, ...props }: Props) {
  const theme = useTheme();
  if (NativeMenu) return (
    <View style={{ flexShrink: 0 }}>
      <View pointerEvents="none" accessibilityElementsHidden importantForAccessibility="no-hide-descendants">
        <AppButton {...props} />
      </View>
      <NativeMenu style={StyleSheet.absoluteFill} accessible accessibilityRole="button" accessibilityLabel={props.accessibilityLabel}
        pointerEvents={props.disabled ? 'none' : 'auto'} accessibilityState={{ disabled: Boolean(props.disabled) }}
        fileLabel={t('comp.file')} imageLabel={t('comp.image')}
        /* Android 原生菜单自绘，颜色跟随当前明暗与主题色。 */
        {...(Platform.OS === 'android'
          ? {
              surfaceColor: theme.color.card,
              textColor: theme.color.text,
              accentColor: theme.color.primary,
            }
          : Platform.OS === 'ios'
          ? { darkMode: theme.mode === 'dark', accentColor: theme.color.primary }
          : {})}
        onPickSource={({ nativeEvent }) => { if (!props.disabled) void onChoose(nativeEvent.source); }} />
    </View>
  );
  if (Platform.OS !== 'android' && Platform.OS !== 'ios') {
    return <AppButton {...props} onPress={() => onChoose('file')} />;
  }
  return <AppButton {...props} onPress={() => openSheet({ kind: 'attachment-source', onChoose })} />;
}

export function AttachmentSourceSheet({ onChoose, onClose }: Pick<Props, 'onChoose'> & { onClose(): void }) {
  const theme = useTheme();
  const bottom = useContext(SafeAreaInsetsContext)?.bottom ?? 0;
  const nativeTop = Platform.OS === 'ios' ? NATIVE_SHEET_TOP_INSET : 0;
  const nativeBottom = Platform.OS === 'ios' ? bottom : 0;
  const edge = Math.max(theme.space.lg, nativeTop, bottom);
  const reportHeight = useReportSheetHeight();
  const pending = useRef<(() => void) | null>(null);
  useEffect(() => () => {
    const choose = pending.current;
    pending.current = null;
    choose?.();
  }, []);
  return (
    <View
      testID="attachment-source-sheet"
      onLayout={event => reportHeight(event.nativeEvent.layout.height)}
      style={{ paddingHorizontal: theme.space.lg, paddingTop: edge - nativeTop, paddingBottom: edge - nativeBottom, gap: theme.space.sm }}
    >
        {(['file', 'image'] as const).map(source => (
          <HapticPressable
            key={source}
            testID={'attachment-source-' + source}
            accessibilityRole="button"
            style={({ pressed }) => ({
              minHeight: 60 * theme.scale,
              borderRadius: theme.radius.card,
              backgroundColor: pressed ? theme.color.cardPressed : theme.color.card,
              flexDirection: 'row',
              alignItems: 'center',
              paddingHorizontal: theme.space.lg,
              paddingVertical: theme.space.sm,
              gap: theme.space.gap - 1,
            })}
            onPress={() => {
              if (pending.current) return;
              pending.current = () => { void onChoose(source); };
              onClose();
            }}
          >
            <Icon name={source} size={20} color={theme.color.textMuted} />
            <Text style={[theme.typography.listTitle, { color: theme.color.text }]}>{t(source === 'file' ? 'comp.file' : 'comp.image')}</Text>
          </HapticPressable>
        ))}
    </View>
  );
}
