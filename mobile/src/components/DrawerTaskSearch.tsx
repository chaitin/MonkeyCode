/** Search the current device's cached task names; selecting a result only locates its row. */
import React, { useMemo, useState } from 'react';
import {
  Keyboard,
  ScrollView,
  StyleSheet,
  Text,
  View,
  useWindowDimensions,
} from 'react-native';
import { Popover } from 'heroui-native/popover';
import { DrawerPanBoundary } from './ConversationDrawer';
import { SearchField } from 'heroui-native/search-field';
import { INPUT_FOCUS_CLASS_NAME } from '../ui/input-focus';
import { useAppPortalHost } from '../ui/settings/controls';
import { HapticPressable } from '../ui/HapticPressable';
import { Icon } from '../ui/Icon';
import { useKeyboardHeight } from '../ui/keyboard';
import { useStyles, useTheme } from '../ui/ThemeProvider';
import type { Theme } from '../ui/theme';

export interface DrawerSearchTask {
  id: string;
  title: string;
  group: string;
}

export function DrawerTaskSearch({
  tasks,
  loading,
  error,
  onLocate,
}: {
  tasks: DrawerSearchTask[];
  loading: boolean;
  error?: string;
  onLocate(id: string): void;
}) {
  const [query, setQuery] = useState('');
  const [focused, setFocused] = useState(false);
  const theme = useTheme();
  const styles = useStyles(makeStyles);
  const portalHost = useAppPortalHost();
  const keyboardHeight = useKeyboardHeight();
  const { height } = useWindowDimensions();
  const normalized = query.trim().toLocaleLowerCase();
  const matches = useMemo(
    () =>
      normalized
        ? tasks.filter(task =>
            task.title.toLocaleLowerCase().includes(normalized),
          )
        : [],
    [normalized, tasks],
  );
  const maxHeight = Math.max(100, Math.min(280, height - keyboardHeight - 200));

  return (
    <DrawerPanBoundary>
      <View collapsable={false}>
        <Popover
          isOpen={focused && normalized.length > 0}
          onOpenChange={open => {
            if (!open) {
              setFocused(false);
              Keyboard.dismiss();
            }
          }}
        >
          <Popover.Trigger asChild>
            <SearchField
              value={query}
              onChange={setQuery}
              collapsable={false}
              accessible={false}
            >
              <SearchField.Group style={styles.field}>
                <SearchField.SearchIcon style={styles.searchIcon}>
                  <Icon name="search" size={16} color={theme.color.textMuted} />
                </SearchField.SearchIcon>
                <SearchField.Input
                  variant="secondary"
                  underlineColorAndroid="transparent"
                  className={INPUT_FOCUS_CLASS_NAME}
                  testID="drawer-task-search"
                  accessibilityLabel="按任务名称搜索"
                  placeholder="搜索任务名称"
                  placeholderTextColor={theme.color.textFaint}
                  selectionColor={theme.color.primary}
                  autoCapitalize="none"
                  autoCorrect={false}
                  onFocus={() => setFocused(true)}
                  onBlur={() => setFocused(false)}
                  style={styles.input}
                />
                <SearchField.ClearButton
                  testID="drawer-search-clear"
                  accessibilityLabel="清空任务搜索"
                >
                  <Icon name="close" size={14} color={theme.color.textMuted} />
                </SearchField.ClearButton>
              </SearchField.Group>
            </SearchField>
          </Popover.Trigger>
          <Popover.Portal hostName={portalHost} disableFullWindowOverlay>
            <Popover.Content
              testID="drawer-search-results"
              presentation="popover"
              placement="bottom"
              align="start"
              width="trigger"
              offset={6}
              style={styles.popup}
            >
              <ScrollView
                keyboardShouldPersistTaps="always"
                style={{ maxHeight }}
                contentContainerStyle={styles.results}
              >
                {matches.length ? (
                  matches.map(task => (
                    <HapticPressable
                      key={task.id}
                      testID={`drawer-search-result-${task.id}`}
                      accessibilityRole="button"
                      accessibilityLabel={`定位任务：${task.title}，${task.group}`}
                      onPress={() => {
                        setQuery('');
                        setFocused(false);
                        Keyboard.dismiss();
                        onLocate(task.id);
                      }}
                      style={({ pressed }) => [
                        styles.result,
                        pressed && styles.pressed,
                      ]}
                    >
                      <Text numberOfLines={2} style={styles.title}>
                        {task.title}
                      </Text>
                      <Text numberOfLines={1} style={styles.group}>
                        {task.group}
                      </Text>
                    </HapticPressable>
                  ))
                ) : (
                  <Text accessibilityLiveRegion="polite" style={styles.empty}>
                    {loading && !tasks.length
                      ? '正在读取任务…'
                      : error && !tasks.length
                      ? '任务暂时无法读取，请稍后重试'
                      : '未找到匹配的任务'}
                  </Text>
                )}
              </ScrollView>
            </Popover.Content>
          </Popover.Portal>
        </Popover>
      </View>
    </DrawerPanBoundary>
  );
}

const makeStyles = (theme: Theme) =>
  StyleSheet.create({
    field: {
      minHeight: 44,
      borderRadius: 14,
      backgroundColor: theme.color.searchBg,
    },
    input: {
      flex: 1,
      minWidth: 0,
      height: 44,
      minHeight: 44,
      paddingLeft: 40,
      paddingRight: 44,
      // HeroUI uses logical padding; Android prioritizes it over left/right.
      paddingStart: 40,
      paddingEnd: 44,
      paddingTop: 0,
      paddingBottom: 0,
      borderRadius: 14,
      color: theme.color.text,
      backgroundColor: theme.color.searchBg,
      ...theme.typography.inputCompact,
      // A fixed paragraph lineHeight shifts UITextField's text and placeholder
      // baseline. Let iOS center its natural font metrics for this single line.
      textAlignVertical: 'center',
      includeFontPadding: false,
    },
    searchIcon: {
      position: 'absolute',
      start: 14,
      top: 0,
      bottom: 0,
      width: 16,
      justifyContent: 'center',
      zIndex: 10,
    },
    popup: {
      padding: 0,
      backgroundColor: theme.color.card,
      borderWidth: 0,
      borderRadius: 16,
      borderCurve: 'continuous',
    },
    results: { padding: theme.space.xs },
    result: {
      minHeight: 52,
      paddingHorizontal: theme.space.gap,
      paddingVertical: theme.space.sm,
      borderRadius: 12,
      justifyContent: 'center',
      gap: theme.space.xxs,
    },
    pressed: { backgroundColor: theme.color.bgPressed },
    title: {
      ...theme.typography.listTitle,
      color: theme.color.text,
    },
    group: {
      ...theme.typography.caption,
      color: theme.color.textMuted,
    },
    empty: {
      padding: theme.space.gap,
      ...theme.typography.description,
      color: theme.color.textMuted,
    },
  });
