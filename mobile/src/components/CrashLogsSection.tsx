import React, { useCallback, useEffect, useRef, useState } from 'react';
import { AppState } from 'react-native';
import {
  crashLogsSupported,
  listCrashArchives,
  shareCrashArchive,
  type CrashArchive,
} from '../native/crash-logs';
import { dateTimeText } from '../lib/time';
import { SettingsSection } from '../ui/settings/SettingsSection';
import { SettingsRow } from '../ui/settings/SettingsRow';
import { showToast } from '../ui/toast';

export function CrashLogsSection() {
  const [archives, setArchives] = useState<CrashArchive[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState(false);
  const [sharing, setSharing] = useState(false);
  const shareInProgress = useRef(false);
  const refresh = useCallback(async () => {
    setLoading(true);
    try {
      setArchives(await listCrashArchives());
      setError(false);
    } catch {
      setError(true);
    } finally {
      setLoading(false);
    }
  }, []);
  useEffect(() => {
    if (!crashLogsSupported()) return;
    refresh();
    const listener = AppState.addEventListener('change', state => {
      if (state === 'active') refresh();
    });
    return () => listener.remove();
  }, [refresh]);
  if (!crashLogsSupported()) return null;
  const share = async (archive: CrashArchive) => {
    if (shareInProgress.current) return;
    shareInProgress.current = true;
    setSharing(true);
    try {
      await shareCrashArchive(archive.name);
    } catch {
      showToast('分享失败，请重试');
    } finally {
      shareInProgress.current = false;
      setSharing(false);
    }
  };
  return (
    <SettingsSection label="崩溃日志" testID="feedback-crash-logs">
      {error ? (
        <SettingsRow label="读取失败，点击重试" onPress={refresh} />
      ) : archives.length ? (
        archives.map(archive => (
          <SettingsRow
            key={archive.name}
            testID={`crash-log-${archive.name}`}
            // 不用 toLocaleString：鸿蒙 RNOH 未实现 Intl 日期格式化
            label={dateTimeText(archive.timestamp) || '时间未知'}
            subtitle={`${archive.name}\n${Math.max(
              1,
              Math.ceil(archive.size / 1024),
            )} KB · 点击分享`}
            subtitleLines={3}
            showChevron={!sharing}
            onPress={() => share(archive)}
          />
        ))
      ) : (
        <SettingsRow label={loading ? '正在读取…' : '暂无崩溃日志'} />
      )}
    </SettingsSection>
  );
}
