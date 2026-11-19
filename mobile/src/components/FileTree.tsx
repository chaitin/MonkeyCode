/**
 * [INPUT]: 依赖 api/workspace 的目录项与改动类型、ui/Icon、ui/toast、主题 token。
 * [OUTPUT]: 可展开的文件树：目录按需展开、文件可点选、长按复制路径、改动标记。
 * [POS]: 工作区「文件」段的上半部分；数据由 WorkspaceScreen 拉取，本组件只管渲染。
 * [PROTOCOL]: path 一律原样回传给调用方，不要在这里拼 cwd；
 *             目录是否展开、子项是否已加载由调用方持有。
 */

import React from 'react';
import {
  ActivityIndicator,
  StyleSheet,
  Text,
  View,
  type TextStyle,
} from 'react-native';
import { HapticPressable } from '../ui/HapticPressable';
import { copyText } from '../lib/clipboard';

import type { WorkspaceEntry, WorkspaceOperation } from '../api/workspace';
import { OPERATION_MARK, OPERATION_TEXT } from '../api/workspace';
import { Icon } from '../ui/Icon';
import { type Theme } from '../ui/theme';
import { useStyles, useTheme } from '../ui/ThemeProvider';
import { showToast } from '../ui/toast';
import { t } from '../i18n';

/** 缩进最多画到第 6 层，再深就和左边框糊在一起了。 */
const MAX_INDENT = 6;

export interface FileTreeProps {
  entries: WorkspaceEntry[];
  /** 目录路径 → 已加载的子项；没有键表示还没展开过 */
  children?: Record<string, WorkspaceEntry[]>;
  /** 目录路径 → 是否展开 */
  expanded?: Record<string, boolean>;
  /** 正在加载子项的目录路径 */
  loadingPath?: string | null;
  /** 当前打开的文件路径 */
  selectedPath?: string | null;
  /** 文件路径 → git 改动类型；用于右侧 A / M / D 标记 */
  marks?: Record<string, WorkspaceOperation>;
  /** 目录路径 → 下一页游标；有值才画「加载更多」 */
  nextOffsets?: Record<string, number | null>;
  onPressEntry(entry: WorkspaceEntry): void;
  onLoadMore?(path: string, offset: number): void;
  /** 递归层级，调用方不传 */
  depth?: number;
}

/** 文件树；目录项点一下展开 / 收起，文件项点一下预览。 */
export function FileTree({
  entries,
  children = {},
  expanded = {},
  loadingPath = null,
  selectedPath = null,
  marks = {},
  nextOffsets = {},
  onPressEntry,
  onLoadMore,
  depth = 0,
}: FileTreeProps): React.JSX.Element {
  const theme = useTheme();
  const styles = useStyles(makeStyles);

  if (entries.length === 0) {
    return (
      <View
        testID="file-tree-empty"
        style={[styles.emptyRow, indentStyle(depth)]}
      >
        <Text style={styles.emptyText}>{t('comp.emptyDir')}</Text>
      </View>
    );
  }

  return (
    <View>
      {entries.map(entry => {
        const isDirectory = entry.kind === 'directory';
        const isOpen = isDirectory && expanded[entry.path] === true;
        const loadedChildren = children[entry.path];
        const loading = loadingPath === entry.path;
        const mark = marks[entry.path];
        const nextOffset = nextOffsets[entry.path];

        return (
          <View key={entry.path}>
            <HapticPressable
              testID={`file-tree-entry-${entry.path}`}
              accessibilityRole="button"
              accessibilityLabel={accessibilityLabel(entry, mark)}
              accessibilityState={{
                selected: selectedPath === entry.path,
                expanded: isDirectory ? isOpen : undefined,
              }}
              onPress={() => onPressEntry(entry)}
              onLongPress={() => {
                try {
                  copyText(entry.path);
                  showToast(t('comp.pathCopied'));
                } catch {
                  showToast(t('common.copyUnsupported'));
                }
              }}
              style={({ pressed }) => [
                styles.row,
                indentStyle(depth),
                selectedPath === entry.path && styles.rowSelected,
                pressed && styles.rowPressed,
              ]}
            >
              <View style={styles.caretSlot}>
                {isDirectory ? (
                  <Icon
                    name={isOpen ? 'chevron-down' : 'chevron-right'}
                    size={9}
                    color={theme.color.textFaint}
                    strokeWidth={1.7}
                  />
                ) : null}
              </View>
              <Icon
                name={isDirectory ? 'folder' : 'file'}
                size={13}
                color={theme.color.textMuted}
              />
              <Text numberOfLines={1} style={styles.name}>
                {entry.name}
              </Text>
              {entry.kind === 'symlink' ? (
                <Text style={styles.symlink}>{t('comp.link')}</Text>
              ) : null}
              {mark ? (
                <Text style={[styles.badge, badgeStyle(mark, styles)]}>
                  {OPERATION_MARK[mark]}
                </Text>
              ) : null}
              {loading ? (
                <ActivityIndicator
                  testID={`file-tree-loading-${entry.path}`}
                  size="small"
                  color={theme.color.textMuted}
                />
              ) : null}
            </HapticPressable>

            {isOpen && loadedChildren !== undefined ? (
              <FileTree
                entries={loadedChildren}
                children={children}
                expanded={expanded}
                loadingPath={loadingPath}
                selectedPath={selectedPath}
                marks={marks}
                nextOffsets={nextOffsets}
                onPressEntry={onPressEntry}
                onLoadMore={onLoadMore}
                depth={depth + 1}
              />
            ) : null}

            {isOpen &&
            nextOffset !== null &&
            nextOffset !== undefined &&
            onLoadMore ? (
              <HapticPressable
                testID={`file-tree-more-${entry.path}`}
                accessibilityRole="button"
                accessibilityLabel={t('c7.loadMoreFiles', { name: entry.name })}
                onPress={() => onLoadMore(entry.path, nextOffset)}
                style={({ pressed }) => [
                  styles.moreRow,
                  indentStyle(depth + 1),
                  pressed && styles.rowPressed,
                ]}
              >
                <Text style={styles.moreText}>{t('comp.loadMore')}</Text>
              </HapticPressable>
            ) : null}
          </View>
        );
      })}
    </View>
  );
}

function accessibilityLabel(
  entry: WorkspaceEntry,
  mark: WorkspaceOperation | undefined,
): string {
  const kind = entry.kind === 'directory' ? t('comp.directory') : t('comp.file');
  const suffix = mark ? `，${OPERATION_TEXT[mark]()}` : '';
  return `${entry.name}，${kind}${suffix}`;
}

/** 改动标记的上色：新增绿、删除红、重命名/修改琥珀。 */
function badgeStyle(
  mark: WorkspaceOperation,
  styles: ReturnType<typeof makeStyles>,
): TextStyle {
  switch (mark) {
    case 'created':
      return styles.badgeAdd;
    case 'deleted':
      return styles.badgeDel;
    case 'conflict':
      return styles.badgeConflict;
    case 'renamed':
    case 'updated':
    default:
      return styles.badgeMod;
  }
}

/**
 * 缩进表。
 *
 * 写在 StyleSheet 里而不是内联计算：eslint 的 no-inline-styles 会把
 * 动态 paddingLeft 当成硬编码样式报出来，而这里其实只有 7 档。
 */
function indentStyle(depth: number): { paddingLeft: number } {
  const level = Math.max(0, Math.min(MAX_INDENT, depth));
  return INDENT[level];
}

const INDENT = [
  { paddingLeft: 14 },
  { paddingLeft: 28 },
  { paddingLeft: 42 },
  { paddingLeft: 56 },
  { paddingLeft: 70 },
  { paddingLeft: 84 },
  { paddingLeft: 98 },
];

const makeStyles = (theme: Theme) =>
  StyleSheet.create({
    row: {
      flexDirection: 'row',
      alignItems: 'center',
      gap: theme.space.sm - 2,
      minHeight: 34,
      paddingRight: theme.space.md,
      borderBottomWidth: 0,
      borderBottomColor: theme.color.border,
    },
    rowSelected: { backgroundColor: theme.color.selected },
    rowPressed: { backgroundColor: theme.color.bgPressed },
    caretSlot: { width: 9, alignItems: 'center' },
    name: {
      flex: 1,
      minWidth: 0,
      ...theme.typography.listTitle,
      color: theme.color.textSecondary,
    },
    symlink: {
      ...theme.typography.caption,
      color: theme.color.textFaint,
    },
    badge: {
      ...theme.typography.caption,
      paddingHorizontal: theme.space.xs,
      paddingVertical: 1,
      borderRadius: theme.radius.xs,
      overflow: 'hidden',
    },
    badgeMod: {
      color: theme.color.warning,
      backgroundColor: theme.color.warningBg,
    },
    badgeAdd: {
      color: theme.color.success,
      backgroundColor: theme.color.successBg,
    },
    badgeDel: {
      color: theme.color.danger,
      backgroundColor: theme.color.dangerBg,
    },
    badgeConflict: {
      color: theme.color.danger,
      backgroundColor: theme.color.dangerBg,
    },
    emptyRow: { paddingVertical: theme.space.sm },
    emptyText: {
      ...theme.typography.description,
      color: theme.color.textFaint,
    },
    moreRow: {
      paddingVertical: theme.space.sm,
      borderBottomWidth: 0,
      borderBottomColor: theme.color.border,
    },
    moreText: {
      ...theme.typography.label,
      color: theme.color.textMuted,
    },
  });

export default FileTree;
