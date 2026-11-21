import React, { useSyncExternalStore } from 'react';
import { Platform, StyleSheet, Text, View } from 'react-native';
import { HapticPressable } from '../ui/HapticPressable';
import { Icon } from '../ui/Icon';
import { documentAction, type SavedDocument } from '../native/file-transfer';
import { showToast } from '../ui/toast';
import { SheetContent } from './SheetContent';
import { useStyles, useTheme } from '../ui/ThemeProvider';
import { t } from '../i18n';

function remoteDirname(path: string): string {
  const end = Math.max(path.lastIndexOf('/'), path.lastIndexOf(String.fromCharCode(92)));
  if (end < 0) return '.';
  if (end === 0 || (end === 2 && path[1] === ':')) return path.slice(0, end + 1);
  return path.slice(0, end);
}

function compactDirectory(path: string): string {
  if (path.length <= 40) return path;
  const backslash = String.fromCharCode(92);
  const sep = path.includes(backslash) ? backslash : '/';
  const parts = path.split(sep);
  const keep = /^[A-Za-z]:/.test(path) ? 1 : path.startsWith(sep + sep) ? 4 : path.startsWith(sep) ? 3 : 2;
  if (parts.length <= keep + 1) return path;
  return [...parts.slice(0, keep), '...', parts[parts.length - 1]].join(sep);
}

export function createDownloadState(sourcePath: string) {
  let snapshot = {
    received: 0,
    total: -1,
    sourcePath,
    failure: '',
    saved: null as SavedDocument | null,
    phase: 'preparing' as
      | 'preparing'
      | 'download'
      | 'saving'
      | 'done'
      | 'cancelled'
      | 'failed',
  };
  const listeners = new Set<() => void>();
  return {
    get: () => snapshot,
    subscribe: (fn: () => void) => {
      listeners.add(fn);
      return () => {
        listeners.delete(fn);
      };
    },
    update: (next: Partial<typeof snapshot>) => {
      snapshot = { ...snapshot, ...next };
      listeners.forEach(fn => fn());
    },
  };
}
export function WorkspaceDownloadSheet({
  name,
  job,
  onClose,
}: {
  name: string;
  job: ReturnType<typeof createDownloadState>;
  onClose(): void;
}) {
  const state = useSyncExternalStore(job.subscribe, job.get);
  const theme = useTheme();
  const styles = useStyles(makeStyles);
  const complete = state.phase === 'saving' || state.phase === 'done';
  const percent = complete
    ? 100
    : state.total > 0
    ? Math.min(100, Math.floor((state.received * 100) / state.total))
    : null;
  return (
    <SheetContent
      compactBottom
      bodyInset="header"
      title={name}
      description={compactDirectory(remoteDirname(state.sourcePath))}
      descriptionLines={1}
      testID="workspace-download-sheet"
      closeTestID="workspace-download-close"
      onClose={onClose}
    >
      <View style={styles.content}>
        <View
          accessibilityRole="progressbar"
          accessibilityValue={
            percent === null ? {} : { min: 0, max: 100, now: percent }
          }
          style={[styles.progressTrack, { backgroundColor: theme.color.borderStrong }]}
        >
          <View
            style={[styles.progressTrack, {
              width: ((percent ?? 0) + '%') as `${number}%`,
              backgroundColor: theme.color.primary,
            }]}
          />
        </View>
        <Text
          accessibilityLiveRegion="polite"
          style={{ color: theme.color.text }}
        >
          {state.phase === 'done'
            ? t('common.done')
            : state.phase === 'saving'
            ? t('common.saving')
            : state.phase === 'cancelled'
            ? t('status.cancelled')
            : state.phase === 'failed'
            ? state.failure
            : state.phase === 'preparing'
            ? t('common.loading')
            : t('vx.downloadFile')}
          {state.phase !== 'failed' && ' · '}
          {state.phase === 'failed' ? null : percent === null
            ? Math.floor(state.received / 1024) + ' KiB'
            : percent + '%'}
        </Text>
        <View style={styles.actions}>
          {[true, false].map(share => {
            /*
              第二个按钮三端统一成「打开下载目录」。

              下载是把文件存到用户选定的位置，用户接下来要的往往是「文件在哪」，
              不是「用哪个应用预览」。各端能用的入口不同：
                鸿蒙 - filemanager://openDirectory，能直接选中该文件；
                安卓 - ACTION_OPEN_DOCUMENT + EXTRA_INITIAL_URI，定位到所在目录；
                iOS  - shareddocuments://，只能进「文件」app 让用户自己找。

              想直接看内容请用工作区页脚的【打开】。
            */
            const openFolder = !share;
            return (
            <HapticPressable
              key={String(share)}
              accessibilityRole="button"
              disabled={!state.saved}
              accessibilityState={{ disabled: !state.saved }}
              style={({ pressed }) => ({
                flex: share ? 3 : 7,
                minHeight: 44,
                flexDirection: 'row',
                alignItems: 'center',
                justifyContent: 'center',
                gap: 6,
                paddingHorizontal: 12,
                borderWidth: 1,
                borderColor: share ? theme.color.borderStrong : theme.color.primary,
                borderRadius: 22,
                backgroundColor: share
                  ? pressed
                    ? theme.color.cardPressed
                    : 'transparent'
                  : pressed
                  ? theme.color.primaryPressed
                  : theme.color.primary,
                opacity: state.saved ? 1 : 0.45,
              })}
              onPress={() => {
                if (state.saved)
                  documentAction(state.saved.uri, share).catch(() =>
                    showToast(t('vx.fileActionFailed')),
                  );
              }}
            >
              <Icon
                name={share ? 'share' : openFolder ? 'folder-open' : 'external-link'}
                size={16}
                color={share ? theme.color.text : theme.color.primaryForeground}
              />
              <Text
                style={{
                  color: share ? theme.color.text : theme.color.primaryForeground,
                }}
              >
                {share
                  ? t('c4.share')
                  : openFolder
                  ? t('vx.openDownloadFolder')
                  : t('vx.openInApp')}
              </Text>
            </HapticPressable>
            );
          })}
        </View>
      </View>
    </SheetContent>
  );
}

const makeStyles = () =>
  StyleSheet.create({
    content: {
      gap: 12,
      paddingTop: 12,
      paddingBottom: Platform.OS === 'ios' ? 0 : 12,
    },
    progressTrack: { height: 4 },
    actions: { flexDirection: 'row', gap: 12 },
  });
