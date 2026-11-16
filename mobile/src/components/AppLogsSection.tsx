/**
 * [INPUT]: 依赖 src/log 的 listAppLogs / shareAppLog。
 * [OUTPUT]: 设置 → 诊断和反馈里的「APP 运行数据」：列出现有日志，点击打包分享。
 * [POS]: 运行日志的用户入口；与崩溃日志同一套交互，但独立分区。
 * [PROTOCOL]: 文件命名与保留策略见 docs/APP-LOGGING.md 第 6 节。
 */
import React, { useCallback, useEffect, useRef, useState } from 'react';
import { AppState } from 'react-native';

import { appLogsSupported, listAppLogs, shareAppLog, type AppLogFile } from '../log';
import { dateTimeText } from '../lib/time';
import { SettingsSection } from '../ui/settings/SettingsSection';
import { SettingsRow } from '../ui/settings/SettingsRow';
import { showToast } from '../ui/toast';
import { t } from '../i18n';

export function AppLogsSection() {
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
      if (!cancelled) showToast(t('comp.shareFailed'));
    } finally {
      shareInProgress.current = false;
      setSharing(false);
    }
  };

  return (
    <>
      <SettingsSection
        label={t('c3.appData')}
        testID="feedback-app-logs"
        description={t('c2.logFileHint')}
      >
        {error ? (
          <SettingsRow label={t('c7.readFailed')} onPress={refresh} />
        ) : files.length ? (
          files.map(file => (
            <SettingsRow
              key={file.name}
              testID={`app-log-${file.name}`}
              // 不用 toLocaleString：鸿蒙 RNOH 未实现 Intl 日期格式化
              label={dateTimeText(file.timestamp) || t('comp.timeUnknown')}
              subtitle={t('c6.logFile', {
      name: file.name,
      size: Math.max(1, Math.ceil(file.size / 1024)),
    })}
              subtitleLines={3}
              showChevron={!sharing}
              onPress={() => share(file)}
            />
          ))
        ) : (
          <SettingsRow label={loading ? t('comp.readingLogs') : t('comp.noLogs')} />
        )}
      </SettingsSection>
    </>
  );
}
