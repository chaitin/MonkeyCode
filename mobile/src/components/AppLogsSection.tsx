/**
 * [INPUT]: 依赖 src/log 的 listAppLogs / shareAppLog。
 * [OUTPUT]: 设置 → 诊断和反馈里的「APP 运行数据」：列出现有日志，点击打包分享。
 * [POS]: 运行日志的用户入口；与崩溃日志同一套交互，但独立分区。
 * [PROTOCOL]: 文件命名与保留策略见 docs/APP-LOGGING.md 第 6 节。
 */
import React, { useCallback, useEffect, useRef, useState } from 'react';
import { AppState, StyleSheet, Text } from 'react-native';

import { appLogsSupported, listAppLogs, shareAppLog, type AppLogFile } from '../log';
import { dateTimeText } from '../lib/time';
import { useStyles } from '../ui/ThemeProvider';
import type { Theme } from '../ui/theme';
import { SettingsSection } from '../ui/settings/SettingsSection';
import { SettingsRow } from '../ui/settings/SettingsRow';
import { showToast } from '../ui/toast';

export function AppLogsSection() {
  const styles = useStyles(makeStyles);
  const [files, setFiles] = useState<AppLogFile[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState(false);
  const [sharing, setSharing] = useState(false);
  const shareInProgress = useRef(false);

  const refresh = useCallback(async () => {
    setLoading(true);
    try {
      setFiles(await listAppLogs());
      setError(false);
    } catch {
      setError(true);
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    if (!appLogsSupported()) return;
    refresh();
    // 回到前台时刷新：后台期间可能已经换过进程、生成了新文件
    const listener = AppState.addEventListener('change', state => {
      if (state === 'active') refresh();
    });
    return () => listener.remove();
  }, [refresh]);

  if (!appLogsSupported()) return null;

  const share = async (file: AppLogFile) => {
    if (shareInProgress.current) return;
    shareInProgress.current = true;
    setSharing(true);
    try {
      await shareAppLog(file.name);
    } catch (failure) {
      // 鸿蒙走系统保存面板，用户取消不是失败，不该弹错误
      const cancelled =
        failure instanceof Error && failure.message === 'share_cancelled';
      if (!cancelled) showToast('分享失败，请重试');
    } finally {
      shareInProgress.current = false;
      setSharing(false);
    }
  };

  return (
    <>
      <SettingsSection label="APP 运行数据" testID="feedback-app-logs">
        {error ? (
          <SettingsRow label="读取失败，点击重试" onPress={refresh} />
        ) : files.length ? (
          files.map(file => (
            <SettingsRow
              key={file.name}
              testID={`app-log-${file.name}`}
              // 不用 toLocaleString：鸿蒙 RNOH 未实现 Intl 日期格式化
              label={dateTimeText(file.timestamp) || '时间未知'}
              subtitle={`${file.name}\n${Math.max(1, Math.ceil(file.size / 1024))} KB · 点击打包导出`}
              subtitleLines={3}
              showChevron={!sharing}
              onPress={() => share(file)}
            />
          ))
        ) : (
          <SettingsRow label={loading ? '正在读取…' : '暂无运行日志'} />
        )}
      </SettingsSection>
      <Text style={styles.note}>
        每次启动一个文件，最多保留 20 份，超出自动删除最旧日志。点击后打包成 ZIP 导出（系统分享或保存到文件）；导出前请确认接收方。
      </Text>
    </>
  );
}

const makeStyles = (theme: Theme) =>
  StyleSheet.create({
    note: {
      marginHorizontal: theme.gutter,
      marginTop: theme.space.sm,
      ...theme.typography.description,
      color: theme.color.textMuted,
    },
  });
