/** Native anchored task actions; all mutations use the existing runtime writer. */
import React, { useState } from 'react';
import {
  Alert,
  Clipboard,
  ScrollView,
  StyleSheet,
  Text,
  View,
} from 'react-native';
import { Popover } from 'heroui-native/popover';
import {
  acquireRuntime,
  ensureConnected,
  releaseRuntime,
} from '../store/sessions';
import { setTaskAttention } from '../store/attention';
import { HapticPressable } from '../ui/HapticPressable';
import { useStyles, useTheme } from '../ui/ThemeProvider';
import type { Theme } from '../ui/theme';
import { Icon } from '../ui/Icon';
import { showToast } from '../ui/toast';
import { useAppPortalHost } from '../ui/settings/controls';

export function TaskMoreMenu({
  machineId,
  sessionId,
  title,
  cwd,
  onNewTask,
  onRemoved,
}: {
  machineId: string;
  sessionId: string;
  title: string;
  cwd?: string;
  onNewTask?(): void;
  onRemoved(): void;
}) {
  const portalHost = useAppPortalHost();
  const styles = useStyles(makeStyles),
    theme = useTheme();
  const [open, setOpen] = useState(false),
    [busy, setBusy] = useState(false);
  const mutate = async (kind: 'archive' | 'delete') => {
    if (busy) return;
    setBusy(true);
    const runtime = acquireRuntime(machineId);
    try {
      await ensureConnected(runtime);
      if (kind === 'archive') await runtime.writer.archive(sessionId, true);
      else {
        const result = await runtime.writer.deleteMany([sessionId]);
        if (!result.deleted.includes(sessionId))
          throw new Error('delete_failed');
      }
      setTaskAttention(machineId, sessionId, false);
      setOpen(false);
      showToast(kind === 'archive' ? '任务已归档' : '任务已删除');
      onRemoved();
    } catch {
      showToast('操作失败，请稍后重试');
    } finally {
      releaseRuntime(machineId);
      setBusy(false);
    }
  };
  return (
    <Popover isOpen={open} onOpenChange={setOpen}>
      <Popover.Trigger
        testID="chat-more"
        accessibilityLabel="更多操作"
        style={styles.trigger}
      >
        <Icon name="more" size={20} color={theme.color.textSecondary} />
      </Popover.Trigger>
      <Popover.Portal hostName={portalHost} disableFullWindowOverlay>
        <Popover.Overlay style={styles.overlay} />
        <Popover.Content
          presentation="popover"
          placement="bottom"
          align="end"
          width={248}
          style={styles.popup}
        >
          <ScrollView>
            <View style={styles.context}>
              <Text numberOfLines={2} style={styles.title}>
                {title}
              </Text>
              <Text numberOfLines={2} style={styles.meta}>
                {cwd || '默认工作区'}
              </Text>
            </View>
            {onNewTask ? (
              <HapticPressable
                testID="chat-new-task"
                accessibilityRole="button"
                accessibilityLabel="新建任务"
                onPress={() => {
                  setOpen(false);
                  onNewTask();
                }}
                style={styles.row}
              >
                <Icon name="plus" size={16} color={theme.color.textMuted} />
                <Text style={styles.label}>新建任务</Text>
              </HapticPressable>
            ) : null}
            <HapticPressable
              accessibilityRole="button"
              accessibilityLabel="复制任务名称"
              onPress={() => {
                try {
                  Clipboard.setString(title);
                  showToast('任务名称已复制');
                } catch {
                  showToast('暂不支持一键复制');
                }
                setOpen(false);
              }}
              style={styles.row}
            >
              <Icon name="pencil" size={16} color={theme.color.textMuted} />
              <Text style={styles.label}>复制任务名称</Text>
            </HapticPressable>
            <HapticPressable
              accessibilityRole="button"
              accessibilityLabel="归档任务"
              disabled={busy}
              onPress={() => {
                mutate('archive').catch(() => undefined);
              }}
              style={styles.row}
            >
              <Icon name="archive" size={16} color={theme.color.textMuted} />
              <Text style={styles.label}>{busy ? '处理中…' : '归档任务'}</Text>
            </HapticPressable>
            <HapticPressable
              accessibilityRole="button"
              accessibilityLabel="删除任务"
              disabled={busy}
              onPress={() =>
                Alert.alert(
                  '删除任务？',
                  '此操作无法恢复，归档可以保留任务记录。',
                  [
                    { text: '取消', style: 'cancel' },
                    {
                      text: '删除',
                      style: 'destructive',
                      onPress: () => {
                        mutate('delete').catch(() => undefined);
                      },
                    },
                  ],
                )
              }
              style={styles.row}
            >
              <Icon name="trash" size={16} color={theme.color.danger} />
              <Text style={[styles.label, styles.danger]}>删除任务</Text>
            </HapticPressable>
          </ScrollView>
        </Popover.Content>
      </Popover.Portal>
    </Popover>
  );
}
const makeStyles = (theme: Theme) =>
  StyleSheet.create({
    trigger: {
      width: 44,
      height: 44,
      alignItems: 'center',
      justifyContent: 'center',
    },
    overlay: { backgroundColor: 'transparent' },
    popup: {
      borderWidth: 0,
      borderRadius: theme.radius.lg,
      backgroundColor: theme.color.card,
      padding: theme.space.xs,
    },
    context: { padding: theme.space.gap },
    title: {
      ...theme.typography.listTitle,
      color: theme.color.text,
    },
    meta: {
      ...theme.typography.description,
      color: theme.color.textMuted,
      marginTop: theme.space.xs,
    },
    row: {
      minHeight: 44,
      flexDirection: 'row',
      alignItems: 'center',
      paddingHorizontal: theme.space.gap,
      gap: theme.space.sm,
    },
    label: {
      ...theme.typography.listTitle,
      color: theme.color.text,
    },
    danger: { color: theme.color.danger },
  });
