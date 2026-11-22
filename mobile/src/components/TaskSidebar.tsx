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
import { useAllPinned } from '../store/sessions';
import { HapticPressable } from '../ui/HapticPressable';
import { Icon } from '../ui/Icon';
import { useStyles, useTheme } from '../ui/ThemeProvider';
import type { Theme } from '../ui/theme';
import { SettingsScope, SettingsButton } from '../ui/settings/controls';
import type { AuthSession } from '../types';
import { useAppUpdate } from '../update/service';
import { t } from '../i18n';
export interface SidebarContentProps {
  visible: boolean;
  session: AuthSession;
  machineId: string;
  deviceLabel: string;
  devicePlatform?: string;
  /** 当前设备是云电脑：侧栏图标换成云。 */
  deviceCloud?: boolean;
  deviceOnline: boolean;
  deviceLoading?: boolean;
  remoteAccessDisabled?: boolean;
  activeSessionId?: string;
  creating?: boolean;
  createDisabled?: boolean;
  createDisabledHint?: string;
  busy?: boolean;
  onClose(): void;
  onProgressChange?(progress: number): void;
  onOpenSession(sessionId: string, cwd: string, title?: string): void;
  onCreate(): void;
  onSettings(): void;
  onDevice(): void;
  onManageAccounts?(): void;
  onAccountSwitched?(session: AuthSession): void;
  onPin(): void;
  onArchive(): void;
  onDelete(): void;
}

export type TaskSidebarProps = Omit<SidebarContentProps, 'onClose'> & {
  onNavigate(action?: () => void): void;
  /** Main conversation paints loading before closing; Modal fallback selects first. */
  onSelectTask?(action: () => void): void;
  /** 独立原生页平台：设置页盖在抽屉上，点设置不需要先收起抽屉。 */
  keepSidebarOnSettings?: boolean;
};

export function TaskSidebar({
  visible,
  session,
  machineId,
  deviceLabel,
  devicePlatform,
  deviceCloud = false,
  activeSessionId,
  busy = false,
  onOpenSession,
  onSettings,
  onDevice,
  onManageAccounts,
  onAccountSwitched,
  onPin,
  onArchive,
  onDelete,
  onNavigate,
  onSelectTask,
  keepSidebarOnSettings = false,
}: TaskSidebarProps) {
  const theme = useTheme();
  const styles = useStyles(makeStyles);
  const insets = useSafeAreaInsets();
  const selection = useSessionSelection();
  // 所选任务都置顶时按钮变成「取消置顶」，与桌面端侧栏同一口径
  const allPinned = useAllPinned(selection.ids);
  const update = useAppUpdate();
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
              <Text style={styles.title}>
                {t('vx.selectedCount', { count: selection.count })}
              </Text>
            ) : (
              <DrawerDeviceButton
                label={deviceLabel}
                platform={devicePlatform}
                cloud={deviceCloud}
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
                  selection.allSelected ? t('comp.deselectAll') : t('comp.selectAll')
                }
                style={styles.selectionOption}
              >
                <Text style={styles.link}>
                  {selection.allSelected ? t('comp.deselectAll') : t('comp.selectAll')}
                </Text>
              </HapticPressable>
              <HapticPressable
                testID="selection-exit"
                onPress={exitSelection}
                disabled={busy}
                accessibilityRole="button"
                accessibilityLabel={t('comp.cancelSelection')}
                style={styles.selectionOption}
              >
                <Text style={styles.secondaryText}>{t('common.cancel')}</Text>
              </HapticPressable>
            </View>
          ) : null}
        </View>
        {machineId ? (
          <DrawerTasks
            key={JSON.stringify([session.serverUrl, session.userId, machineId])}
            machineId={machineId}
            activeSessionId={activeSessionId}
            onOpenSession={(id, cwd, title) => {
              if (busy) return;
              if (id === activeSessionId) {
                close();
                return;
              }
              const action = () => onOpenSession(id, cwd, title);
              if (onSelectTask) onSelectTask(action);
              else {
                action();
                close();
              }
            }}
          />
        ) : (
          <View style={styles.listPlaceholder} />
        )}
        <View
          style={[
            styles.footer,
            { paddingBottom: Math.max(12, insets.bottom) },
          ]}
        >
          {selection.active ? (
            <View style={styles.bulkActions}>
              <SettingsButton
                testID="selection-pin"
                variant="secondary"
                accessibilityLabel={
                  allPinned ? t('uiX.unpinSelected') : t('uiX.pinSelected')
                }
                disabled={busy || !selection.count}
                onPress={onPin}
                style={styles.bulkButton}
              >
                <SettingsButton.Label style={styles.secondaryText}>
                  {allPinned ? t('comp.unpin') : t('comp.pin')}
                </SettingsButton.Label>
              </SettingsButton>
              <SettingsButton
                testID="selection-archive"
                variant="secondary"
                accessibilityLabel={t('uiX.archiveSelected')}
                disabled={busy || !selection.count}
                onPress={onArchive}
                style={styles.bulkButton}
              >
                <SettingsButton.Label style={styles.secondaryText}>
                  {busy ? t('comp.working') : t('comp.archive')}
                </SettingsButton.Label>
              </SettingsButton>
              <SettingsButton
                testID="selection-delete"
                variant="danger-soft"
                accessibilityLabel={t('uiX.deleteSelected')}
                disabled={busy || !selection.count}
                onPress={onDelete}
                style={styles.bulkButton}
              >
                <SettingsButton.Label style={styles.dangerText}>
                  {t('vx.deleteAction')}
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
                  iconFeedback
                  accessibilityRole="button"
                  accessibilityLabel={t('comp.openSettings')}
                  onPress={() => {
                    /*
                      独立原生页平台：设置页会盖在抽屉之上，抽屉不用收起，
                      返回时仍保持原来的打开状态。legacy 页面栈仍在抽屉的
                      位移/缩放层里，必须先收起再切页。
                    */
                    onSettings();
                    if (!keepSidebarOnSettings) close();
                  }}
                  style={styles.iconButton}
                >
                  <Icon
                    name="settings"
                    size={20}
                    color={theme.color.textMuted}
                  />
                  {update.available ? (
                    <View
                      testID="drawer-settings-update-dot"
                      style={styles.updateDot}
                    />
                  ) : null}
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
    // 有可用更新时在设置图标右上角点一颗小红点，与设置页行尾同色。
    updateDot: {
      position: 'absolute',
      top: 9,
      right: 9,
      width: 7,
      height: 7,
      borderRadius: 4,
      backgroundColor: theme.color.danger,
    },
    accountRow: {
      flexDirection: 'row',
      alignItems: 'center',
      gap: theme.space.xs,
    },
    device: { alignItems: 'flex-start', marginTop: 8, marginBottom: 18 },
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
    // 三个按钮平分一行：间距与左右内边距收紧，四种语言的长词也放得下
    bulkActions: { flexDirection: 'row', gap: 8 },
    bulkButton: {
      flex: 1,
      minWidth: 0,
      minHeight: 48,
      borderRadius: 12,
      paddingHorizontal: 4,
    },
  });
