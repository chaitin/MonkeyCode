/** Content-sized list sheets; measured content owns height, available screen space only limits overflow. */
import React, { useContext, useEffect, useState } from 'react';
import {
  Platform,
  ScrollView,
  StyleSheet,
  Text,
  useWindowDimensions,
  View,
} from 'react-native';
import { SafeAreaInsetsContext } from 'react-native-safe-area-context';
import { SheetHeightContext, useReportSheetHeight } from '../ui/sheet-height';
import { useStyles, useTheme } from '../ui/ThemeProvider';
import type { Theme } from '../ui/theme';
import { SheetCloseButton } from './SheetControls';

export function SheetContent({
  title,
  description,
  descriptionVariant = 'body',
  bodyInset = 'default',
  testID,
  closeTestID,
  onClose,
  children,
}: {
  title: string;
  description: string;
  /** 分组标题样式：与卡片分组标题一致，用于「更新说明」这类小节。 */
  descriptionVariant?: 'body' | 'section';
  /** 内容左右留白：header 与标题对齐；default 沿用既有弹层。 */
  bodyInset?: 'default' | 'header';
  testID: string;
  closeTestID: string;
  onClose(): void;
  children: React.ReactNode;
}) {
  const theme = useTheme();
  const styles = useStyles(makeStyles);
  const insets = useContext(SafeAreaInsetsContext);
  const customHost = useContext(SheetHeightContext) !== null;
  const { height } = useWindowDimensions();
  const nativeFit = Platform.OS === 'ios' && !customHost;
  const bottom = insets?.bottom ?? 0;
  const gap = Math.max(16, theme.space.md);
  /*
    Android 的自绘面板没有系统给的上下留白：标题几乎贴着圆角，底部按钮也贴
    着面板下沿。这里在顶部和底部各补一档，让标题与主操作都有呼吸；iOS 原生
    formSheet 由系统拖拽条和 detent 安全区让位，维持原值。
  */
  const androidExtra = Platform.OS === 'android' ? theme.space.sm : 0;
  // UIKit adds the home-indicator inset to a content detent. Other hosts need it here.
  const bottomPadding = nativeFit
    ? Math.max(0, gap - bottom)
    : Math.max(gap, bottom) + androidExtra;
  const availableHeight = Math.max(
    1,
    height - (insets?.top ?? 0) - bottom - 32,
  );
  const [headerHeight, setHeaderHeight] = useState(0);
  const [bodyHeight, setBodyHeight] = useState(0);
  const naturalHeight =
    headerHeight > 0 && bodyHeight > 0 ? headerHeight + bodyHeight : undefined;
  const reportHeight = useReportSheetHeight();
  useEffect(() => {
    if (naturalHeight !== undefined) reportHeight(naturalHeight);
  }, [naturalHeight, reportHeight]);
  return (
    <View
      testID={testID}
      style={[
        styles.panel,
        {
          maxHeight: availableHeight,
          height:
            naturalHeight === undefined
              ? undefined
              : Math.min(naturalHeight, availableHeight),
        },
      ]}
    >
      <View
        testID={`${testID}-header`}
        style={[styles.header, androidExtra > 0 && styles.headerAndroidExtra]}
        onLayout={event => setHeaderHeight(event.nativeEvent.layout.height)}
      >
        <View style={styles.headerBody}>
          <Text style={styles.title}>{title}</Text>
          <Text
            style={[
              styles.description,
              descriptionVariant === 'section' ? styles.descriptionSection : null,
            ]}
          >
            {description}
          </Text>
        </View>
        <SheetCloseButton onPress={onClose} testID={closeTestID} />
      </View>
      <ScrollView
        testID={`${testID}-scroll`}
        style={styles.scroll}
        contentContainerStyle={[
          styles.body,
          bodyInset === 'header' ? styles.bodyHeaderInset : null,
          { paddingBottom: bottomPadding },
        ]}
        automaticallyAdjustContentInsets={false}
        contentInsetAdjustmentBehavior="never"
        onContentSizeChange={(_width, contentHeight) =>
          setBodyHeight(contentHeight)
        }
        keyboardShouldPersistTaps="handled"
      >
        {children}
      </ScrollView>
    </View>
  );
}
const makeStyles = (theme: Theme) =>
  StyleSheet.create({
    panel: { flexGrow: 0, flexShrink: 1 },
    header: {
      flexDirection: 'row',
      alignItems: 'flex-start',
      gap: theme.space.gap,
      paddingTop: theme.space.md - 2,
      paddingHorizontal: theme.space.md + 4,
      paddingBottom: theme.space.sm,
    },
    /** Android 自绘面板的标题上方留白：比默认多一档，避免标题贴着圆角。 */
    headerAndroidExtra: { paddingTop: theme.space.md - 2 + theme.space.sm },
    headerBody: { flex: 1 },
    title: { ...theme.typography.title, color: theme.color.text },
    description: {
      marginTop: theme.space.xs + 1,
      ...theme.typography.description,
      color: theme.color.textMuted,
    },
    // 分组标题：字号更小、用次级文字色，与大标题拉开一档间距。
    descriptionSection: {
      marginTop: theme.space.md,
      ...theme.typography.section,
      color: theme.color.textSecondary,
    },
    scroll: { flexGrow: 0, flexShrink: 1 },
    body: { paddingHorizontal: theme.space.gap + 2 },
    bodyHeaderInset: { paddingHorizontal: theme.space.md + 4 },
  });
