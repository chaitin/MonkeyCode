/** A shared column grid is always visible; separate native probes measure intrinsic widths. */
import React, { useRef, useState, useSyncExternalStore } from 'react';
import {
  ScrollView,
  StyleSheet,
  Text,
  View,
  useWindowDimensions,
} from 'react-native';
import { useStyles, useTheme } from '../../ui/ThemeProvider';
import type { Theme } from '../../ui/theme';
import { DrawerPanBoundary } from '../ConversationDrawer';
import { InlineContent } from './Inline';
import { isMathJaxReady, subscribeMathJax } from '../../lib/latex';
import { tableColumnWidths } from './layout';
import type { BlockToken } from './parse';

type Table = Extract<BlockToken, { type: 'table' }>;
export const MarkdownTable = React.memo(function MarkdownTableContent({
  block,
  serverUrl,
  textColor,
}: {
  block: Table;
  serverUrl?: string;
  textColor?: string;
}) {
  const styles = useStyles(makeStyles);
  const theme = useTheme();
  const { fontScale, width: screenWidth } = useWindowDimensions();
  const mathReady = useSyncExternalStore(subscribeMathJax, isMathJaxReady, isMathJaxReady);
  const [viewport, setViewport] = useState(0);
  const availableWidth =
    viewport || Math.max(1, screenWidth - theme.gutter * 2);
  const columnLimit = Math.max(
    180 * theme.scale,
    Math.min(320 * theme.scale, availableWidth * 0.8),
  );
  const count = Math.max(
    1,
    block.header.length,
    ...block.rows.map(row => row.length),
  );
  const rows = [block.header, ...block.rows].map(row =>
    Array.from({ length: count }, (_, column) => row[column] ?? []),
  );
  // Viewport-only stretch changes reuse measurements. A new intrinsic limit, font
  // or source remounts the probes so unchanged-size cells still emit onLayout.
  const measurementKey = JSON.stringify([
    block,
    // 排版器就绪后重新测量，避免沿用加载时的源码宽度。
    mathReady,
    theme.scale,
    fontScale,
    columnLimit,
  ]);
  const activeKey = useRef(measurementKey);
  activeKey.current = measurementKey;
  const [measurements, setMeasurements] = useState<{
    key: string;
    cells: Record<string, number>;
  }>({ key: measurementKey, cells: {} });
  const cells = measurements.key === measurementKey ? measurements.cells : {};
  const measured = rows.every((row, r) =>
    row.every((_, c) => cells[`${r}:${c}`] !== undefined),
  );
  const widths = measured
    ? tableColumnWidths(
        rows.map((row, r) => row.map((_, c) => cells[`${r}:${c}`])),
        availableWidth,
      )
    : Array.from({ length: count }, () =>
        Math.max(60 * theme.scale, availableWidth / count),
      );
  const tableWidth = widths.reduce((total, width) => total + width, 0);

  const renderCell = (row: number, column: number) => (
    <Text
      selectable
      style={[
        styles.text,
        row === 0 && styles.headerText,
        { textAlign: block.alignments[column] },
      ]}
    >
      <InlineContent
        tokens={rows[row][column]}
        serverUrl={serverUrl}
        textStyle={{
          ...theme.typography.messageTable,
          ...(row === 0 ? theme.typography.messageEmphasis : {}),
          color: textColor ?? theme.color.text,
        }}
      />
    </Text>
  );
  return (
    <DrawerPanBoundary>
      <ScrollView
        testID="markdown-table-scroll"
        horizontal
        bounces={false}
        alwaysBounceHorizontal={false}
        alwaysBounceVertical={false}
        overScrollMode="never"
        nestedScrollEnabled
        showsHorizontalScrollIndicator
        style={styles.scroll}
        onLayout={({ nativeEvent: { layout } }) => {
          if (layout.width > 0)
            setViewport(current =>
              Math.abs(current - layout.width) < 0.5 ? current : layout.width,
            );
        }}
      >
        <View style={{ width: tableWidth }}>
          {!measured ? (
            <View
              key={measurementKey}
              testID="markdown-table-measurements"
              pointerEvents="none"
              accessibilityElementsHidden
              importantForAccessibility="no-hide-descendants"
              accessible={false}
              collapsable={false}
              style={[styles.measurements, { width: columnLimit }]}
            >
              {rows.map((row, r) =>
                row.map((_, c) => (
                  <View
                    key={`${r}:${c}`}
                    testID={`markdown-measure-cell-${r}-${c}`}
                    style={[styles.cell, { maxWidth: columnLimit }]}
                    onLayout={({ nativeEvent: { layout } }) => {
                      if (
                        activeKey.current !== measurementKey ||
                        !(layout.width > 0)
                      )
                        return;
                      setMeasurements(current => {
                        const previous =
                          current.key === measurementKey ? current.cells : {};
                        return previous[`${r}:${c}`] === layout.width
                          ? current
                          : {
                              key: measurementKey,
                              cells: {
                                ...previous,
                                [`${r}:${c}`]: layout.width,
                              },
                            };
                      });
                    }}
                  >
                    {renderCell(r, c)}
                  </View>
                )),
              )}
            </View>
          ) : null}
          <View
            style={[styles.table, { width: tableWidth }]}
            testID="markdown-table"
          >
            {rows.map((row, r) => (
              <View
                key={r}
                style={[
                  styles.row,
                  r === 0 ? styles.header : r % 2 === 0 && styles.alternate,
                ]}
              >
                {row.map((_, c) => (
                  <View
                    key={c}
                    testID={`markdown-cell-${r}-${c}`}
                    style={[styles.cell, { width: widths[c] }]}
                  >
                    {renderCell(r, c)}
                  </View>
                ))}
              </View>
            ))}
          </View>
        </View>
      </ScrollView>
    </DrawerPanBoundary>
  );
});
const makeStyles = (theme: Theme) =>
  StyleSheet.create({
    scroll: {
      flexGrow: 0,
      flexShrink: 0,
      maxWidth: '100%',
      alignSelf: 'stretch',
      marginVertical: theme.space.xs,
    },
    measurements: {
      position: 'absolute',
      top: 0,
      left: 0,
      opacity: 0,
      alignItems: 'flex-start',
    },
    /*
      表格面与执行过程卡片同一口径：半透明底，让自定义对话背景透出来。
      表头和斑马纹是叠在它上面的淡主色，不是另两种实心底——
      实心底会把底下那层半透明弄得没有意义。
    */
    table: {
      borderRadius: theme.radius.md,
      overflow: 'hidden',
      backgroundColor: theme.color.markdownTableBg,
    },
    row: { flexDirection: 'row', alignItems: 'stretch' },
    header: { backgroundColor: theme.color.markdownTableHeader },
    alternate: { backgroundColor: theme.color.markdownTableStripe },
    cell: {
      minWidth: 60 * theme.scale,
      flexShrink: 0,
      paddingHorizontal: theme.space.gap,
      paddingVertical: theme.space.sm,
    },
    text: { ...theme.typography.messageTable, color: theme.color.text },
    headerText: theme.typography.messageEmphasis,
  });
