/** Persistent sidebar content; device sheets open in place, detail pages follow closing. */
import React from 'react';
import { StyleSheet, Text, View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { DrawerTasks } from './DrawerTasks';
import { DrawerDeviceButton, DrawerAccountSwitcher } from './DrawerControls';
import {
  exitSelection,
  toggleSelectAll,
  useSessionSelection,
} from '../store/selection';
import { HapticPressable } from '../ui/HapticPressable';
import { Icon } from '../ui/Icon';
import { IconGlyph } from '../ui/IconGlyph';
import { useStyles, useTheme } from '../ui/ThemeProvider';
import type { Theme } from '../ui/theme';
import { SettingsScope, SettingsButton } from '../ui/settings/controls';
import type { TaskDrawerProps } from './TaskDrawer';

export type TaskSidebarProps = Omit<TaskDrawerProps, 'onClose'> & {
  onNavigate(action?: () => void): void;
};

export function TaskSidebar({
  visible,
  session,
  machineId,
  deviceLabel,
  devicePlatform,
  activeSessionId,
  creating,
  createDisabled,
  createDisabledHint,
  busy = false,
  onOpenSession,
  onCreate,
  onSettings,
  onProjects,
  onDevice,
  onManageAccounts,
  onAccountSwitched,
  onArchive,
  onDelete,
  onNavigate,
}: TaskSidebarProps) {
  const theme = useTheme();
  const styles = useStyles(makeStyles);
  const insets = useSafeAreaInsets();
  const selection = useSessionSelection();
  const close = (action?: () => void) => {
    if (!busy) onNavigate(action);
  };
  const requestClose = () => {
    if (busy) return;
    if (selection.active) exitSelection();
    else close();
  };
  return (
    <View
      style={styles.panel}
      onAccessibilityEscape={requestClose}
      accessibilityElementsHidden={!visible}
      importantForAccessibility={visible ? 'auto' : 'no-hide-descendants'}
    >
      <SettingsScope>
        <View style={[styles.top, { paddingTop: insets.top + 8 }]}>
          <View style={styles.titleRow}>
            {selection.active ? (
              <Text style={styles.title}>已选择 {selection.count} 项</Text>
            ) : (
              <DrawerDeviceButton
                label={deviceLabel}
                platform={devicePlatform}
                onPress={() => {
                  if (!busy) onDevice();
                }}
              />
            )}
          </View>
          {selection.active ? (
            <View style={styles.selectionHeader}>
              <HapticPressable
                testID="selection-all"
                onPress={toggleSelectAll}
                disabled={busy}
                accessibilityRole="button"
                accessibilityLabel={
                  selection.allSelected ? '全不选' : '全选任务'
                }
                style={styles.selectionOption}
              >
                <Text style={styles.link}>
                  {selection.allSelected ? '全不选' : '全选任务'}
                </Text>
              </HapticPressable>
              <HapticPressable
                testID="selection-exit"
                onPress={exitSelection}
                disabled={busy}
                accessibilityRole="button"
                accessibilityLabel="取消选择"
                style={styles.selectionOption}
              >
                <Text style={styles.secondaryText}>取消</Text>
              </HapticPressable>
            </View>
          ) : null}
        </View>
        {machineId ? (
          <DrawerTasks
            key={JSON.stringify([session.serverUrl, session.userId, machineId])}
            machineId={machineId}
            activeSessionId={activeSessionId}
            onOpenSession={(id, cwd, title) =>
              close(() => onOpenSession(id, cwd, title))
            }
            onManageProjects={onProjects ? () => close(onProjects) : undefined}
          />
        ) : (
          <View style={styles.listPlaceholder} />
        )}
        {!selection.active ? (
          <View style={styles.createArea}>
            <SettingsButton
              testID="drawer-new-task"
              accessibilityLabel="新建任务"
              accessibilityRole="button"
              disabled={creating || createDisabled}
              onPress={() => close(onCreate)}
              style={styles.create}
            >
              <Icon
                name="plus"
                size={18}
                color={theme.color.primaryForeground}
              />
              <SettingsButton.Label style={styles.createText}>
                新建任务
              </SettingsButton.Label>
            </SettingsButton>
            {createDisabled && createDisabledHint ? (
              <Text style={styles.hint}>{createDisabledHint}</Text>
            ) : null}
          </View>
        ) : null}
        <View
          style={[
            styles.footer,
            { paddingBottom: Math.max(12, insets.bottom) },
          ]}
        >
          {selection.active ? (
            <View style={styles.bulkActions}>
              <SettingsButton
                testID="selection-archive"
                variant="secondary"
                accessibilityLabel="归档所选任务"
                disabled={busy || !selection.count}
                onPress={onArchive}
                style={styles.bulkButton}
              >
                <SettingsButton.Label style={styles.secondaryText}>
                  {busy ? '处理中…' : '归档'}
                </SettingsButton.Label>
              </SettingsButton>
              <SettingsButton
                testID="selection-delete"
                variant="danger-soft"
                accessibilityLabel="删除所选任务"
                disabled={busy || !selection.count}
                onPress={onDelete}
                style={styles.bulkButton}
              >
                <SettingsButton.Label style={styles.dangerText}>
                  删除
                </SettingsButton.Label>
              </SettingsButton>
            </View>
          ) : (
            <>
              <View style={styles.accountRow}>
                <DrawerAccountSwitcher
                  active={visible}
                  session={session}
                  onSwitched={next => {
                    close(() => onAccountSwitched?.(next));
                  }}
                  onManage={() => close(onManageAccounts ?? onSettings)}
                />
                <HapticPressable
                  testID="drawer-settings"
                  accessibilityRole="button"
                  accessibilityLabel="打开设置"
                  onPress={() => close(onSettings)}
                  style={styles.iconButton}
                >
                  <IconGlyph
                    name="settings"
                    size={20}
                    color={theme.color.textMuted}
                  />
                </HapticPressable>
              </View>
            </>
          )}
        </View>
      </SettingsScope>
    </View>
  );
}
const makeStyles = (theme: Theme) =>
  StyleSheet.create({
    root: { flex: 1 },
    backdrop: {
      ...StyleSheet.absoluteFillObject,
      backgroundColor: 'rgba(0,0,0,0.34)',
    },
    panel: { flex: 1, backgroundColor: theme.color.sidebarBg },
    listPlaceholder: { flex: 1 },
    top: { paddingHorizontal: theme.space.md, paddingBottom: theme.space.xs },
    titleRow: {
      flexDirection: 'row',
      alignItems: 'center',
      justifyContent: 'space-between',
    },
    title: {
      ...theme.typography.navigation,
      color: theme.color.text,
    },
    iconButton: {
      width: 44,
      height: 44,
      alignItems: 'center',
      justifyContent: 'center',
      borderRadius: 12,
    },
    accountRow: {
      flexDirection: 'row',
      alignItems: 'center',
      gap: theme.space.xs,
    },
    device: { alignItems: 'flex-start', marginTop: 8, marginBottom: 18 },
    createArea: {
      paddingHorizontal: theme.space.md,
      paddingTop: theme.space.xs,
    },
    create: {
      height: 46,
      minHeight: 46,
      borderRadius: 14,
      backgroundColor: theme.color.primary,
      gap: 8,
    },
    createText: {
      ...theme.typography.label,
      color: theme.color.primaryForeground,
    },
    hint: {
      ...theme.typography.description,
      color: theme.color.textMuted,
      marginTop: 8,
    },
    footer: {
      paddingTop: 12,
      paddingHorizontal: 16,
      borderTopWidth: 0,
      borderTopColor: theme.color.border,
    },
    account: {
      minHeight: 56,
      flexDirection: 'row',
      alignItems: 'center',
      gap: 12,
      paddingHorizontal: 8,
      borderRadius: 12,
    },
    accountName: {
      flex: 1,
      ...theme.typography.listTitle,
      color: theme.color.text,
    },
    projects: {
      minHeight: 48,
      flexDirection: 'row',
      alignItems: 'center',
      gap: 12,
      paddingHorizontal: 8,
    },
    secondaryText: {
      ...theme.typography.label,
      color: theme.color.textSecondary,
    },
    dangerText: {
      ...theme.typography.label,
      color: theme.color.danger,
    },
    selectionHeader: {
      flexDirection: 'row',
      alignItems: 'center',
      justifyContent: 'space-between',
      marginTop: 8,
    },
    selectionOption: { minHeight: 44, justifyContent: 'center' },
    link: {
      ...theme.typography.label,
      color: theme.color.primary,
    },
    bulkActions: { flexDirection: 'row', gap: 10 },
    bulkButton: { flex: 1, minHeight: 48, borderRadius: 12 },
  });
