/**
 * [INPUT]: 标题、列表、宿主类型与安全区。
 * [OUTPUT]: 固定标题和按内容定高的滚动视口。
 * [POS]: 选择器与说明弹层共用的内容组件。
 * [PROTOCOL]: 选择列表延伸的是视口，安全区留白随内容滚动，不绘制固定底条。
 */
import React, { useContext, useEffect, useState } from 'react';
import {
  Platform,
  ScrollView,
  StyleSheet,
  Text,
  useWindowDimensions,
  View,
  type ViewProps,
} from 'react-native';
import { SafeAreaInsetsContext } from 'react-native-safe-area-context';
import { SheetHeightContext, useReportSheetHeight } from '../ui/sheet-height';
import { NATIVE_SHEET_TOP_INSET } from '../ui/sheet-geometry';
import { useStyles, useTheme } from '../ui/ThemeProvider';
import type { Theme } from '../ui/theme';
import { SheetCloseButton } from './SheetControls';

type SheetHeaderProps = {
  title: string;
  description: string;
  descriptionLines?: number;
  descriptionVariant?: 'body' | 'section';
  compactPath?: boolean;
  testID: string;
  closeTestID: string;
  onClose(): void;
  onLayout?: ViewProps['onLayout'];
};

export function SheetHeader({ title, description, descriptionLines, descriptionVariant, compactPath,
  testID, closeTestID, onClose, onLayout }: SheetHeaderProps) {
  const styles = useStyles(makeStyles);
  return (
    <View testID={testID} onLayout={onLayout}
      style={[styles.header, Platform.OS === 'android' && styles.headerAndroidExtra]}>
      <View style={styles.headerBody}>
        <Text style={styles.title} numberOfLines={compactPath ? 1 : undefined}>{title}</Text>
        {description ? (
          <Text numberOfLines={descriptionLines} ellipsizeMode={compactPath ? 'middle' : 'tail'}
            style={[styles.description, descriptionVariant === 'section' && styles.descriptionSection]}>
            {description}
          </Text>
        ) : null}
      </View>
      <SheetCloseButton onPress={onClose} testID={closeTestID} />
    </View>
  );
}

export function SheetContent({
  title,
  description,
  descriptionVariant = 'body',
  descriptionLines,
  bodyInset = 'default',
  scrollToBottomEdge = false,
  compactBottom = false,
  compactPath = false,
  testID,
  closeTestID,
  onClose,
  children,
}: {
  title: string;
  description: string;
  descriptionLines?: number;
  /** 分组标题样式：与卡片分组标题一致，用于「更新说明」这类小节。 */
  descriptionVariant?: 'body' | 'section';
  /** 内容左右留白：header 与标题对齐；default 沿用既有弹层。 */
  bodyInset?: 'default' | 'header';
  scrollToBottomEdge?: boolean;
  /** 紧凑操作面板：系统底部安全区已足够时，不再叠加内容留白。 */
  compactBottom?: boolean;
  compactPath?: boolean;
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
  const extension = nativeFit && scrollToBottomEdge ? bottom : 0;
  const gap = Math.max(16, theme.space.md);
  // 下载弹层只借用最多 8pt 底部空间，距屏幕底边仍至少保留一档留白。
  const compactOverlap = nativeFit && compactBottom
    ? Math.min(8, Math.max(0, bottom - gap))
    : 0;
  /*
    Android 的自绘面板没有系统给的上下留白：标题几乎贴着圆角，底部按钮也贴
    着面板下沿。这里在顶部和底部各补一档，让标题与主操作都有呼吸；iOS 原生
    formSheet 由系统拖拽条和 detent 安全区让位，维持原值。
  */
  const androidExtra = Platform.OS === 'android' ? theme.space.sm : 0;
  /*
    原生 sheet 的 detent 已含底部安全区，不能再叠加 home indicator；但列表
    滚到底时最后一行仍要离圆角留一档，否则会被 sheet 底边裁掉。
  */
  const bottomPadding = nativeFit
    ? Math.max(0, gap - (compactBottom ? bottom : 0)) + extension
    : Math.max(gap, bottom) + androidExtra;
  const availableHeight = Math.max(
    1,
    height -
      (insets?.top ?? 0) -
      (bottom - extension) -
      32 -
      (nativeFit ? NATIVE_SHEET_TOP_INSET : 0),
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
          // UIKit 会在 fitToContents 的测量值之外再加安全区；不要把它算两次。
          marginBottom: -(extension || compactOverlap),
          maxHeight: availableHeight,
          height: naturalHeight === undefined ? undefined : Math.min(naturalHeight, availableHeight),
        },
      ]}
    >
      <SheetHeader
        testID={`${testID}-header`}
        title={title} description={description} descriptionLines={descriptionLines}
        descriptionVariant={descriptionVariant} compactPath={compactPath} closeTestID={closeTestID} onClose={onClose}
        onLayout={event => setHeaderHeight(event.nativeEvent.layout.height)}
      />
      {/*
        列表必须装在一个裁切的宿主里，不能直接挂在面板下。

        正常情况下，react-native-screens 沿第一个子视图找不到这个 ScrollView
        （header 在前面），不会改它的 frame；这层宿主是兜底：万一以后原生
        再把它铺到整个 sheet，多出来的高度也只会被宿主裁掉，不会盖住标题。
      */}
      <View style={styles.scrollHost}>
        <ScrollView
          testID={`${testID}-scroll`}
          style={styles.scroll}
          contentContainerStyle={[
            styles.body,
            bodyInset === 'header' ? styles.bodyHeaderInset : null,
            { paddingBottom: bottomPadding },
          ]}
          automaticallyAdjustContentInsets={false}
          bounces={nativeFit ? false : undefined}
          /*
            安卓与鸿蒙禁掉边缘回弹。

            iOS 靠 bounces=false 关闭；这两个平台的 `bounces` 不是同一套实现，
            要显式写 overScrollMode='never'（RNOH 会映射成 ArkUI 的
            ARKUI_EDGE_EFFECT_NONE）。弹层高度本来就贴着内容，往回拉会出现
            顶部露出一条底色、内容被拽出面板再弹回的抖动，看起来像布局错位。
          */
          overScrollMode={nativeFit ? undefined : 'never'}
          scrollEnabled={!nativeFit || naturalHeight === undefined || naturalHeight > availableHeight}
          contentInsetAdjustmentBehavior="never"
          onContentSizeChange={(_width, contentHeight) =>
            setBodyHeight(contentHeight)
          }
          keyboardShouldPersistTaps="handled"
        >
          {children}
        </ScrollView>
      </View>
    </View>
  );
}
const makeStyles = (theme: Theme) =>
  StyleSheet.create({
    panel: {
      flexGrow: 0,
      flexShrink: 1,
      overflow: 'hidden',
    },
    header: {
      /*
        标题永远压不住：内容再怎么被原生挪位置，也从标题下沿开始。

        不要给 header 加 zIndex。Fabric 会按 zIndex 调整原生 subview 的
        顺序；一旦 scrollHost 排到 header 前面，react-native-screens 沿
        「第一个子视图」查找 ScrollView 时就会命中它，并把这个 ScrollView 的
        frame 设成整块 sheet。布局高度和 UIScrollView 的 bounds 对不上，
        滚到底也会有一截内容留在可视区下面。保持默认顺序，查找会停在 header。
      */
      flexShrink: 0,
      backgroundColor: theme.color.bgSubtle,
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
    /** 列表宿主：原生若把 ScrollView 撑到整块 sheet，也只在这里面溢出，被裁掉。 */
    scrollHost: { flexGrow: 0, flexShrink: 1, overflow: 'hidden' },
    scroll: { flexGrow: 0, flexShrink: 1 },
    body: { paddingHorizontal: theme.space.gap + 2 },
    bodyHeaderInset: { paddingHorizontal: theme.space.md + 4 },
  });
