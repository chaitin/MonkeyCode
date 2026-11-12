/**
 * [INPUT]: 依赖 update/service 的更新状态与操作、构建版本及统一设置组件。
 * [OUTPUT]: 导出 AppUpdateSection，展示版本日志、下载进度和平台更新入口。
 * [POS]: 设置更新页的内容；只读取公共分发状态，不依赖已登录账号。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
import React, { useEffect, useState } from 'react';
import { Linking, Platform, StyleSheet, Text, View } from 'react-native';
import { APP_VERSION } from '../build';
import { SettingsSection } from '../ui/settings/SettingsSection';
import { SettingsRow } from '../ui/settings/SettingsRow';
import { SettingsButton } from '../ui/settings/controls';
import { useStyles } from '../ui/ThemeProvider';
import type { Theme } from '../ui/theme';
import { showToast } from '../ui/toast';
import { beginUpdate, cancelUpdateDownload, checkForUpdates, loadVersionHistory, useAppUpdate } from '../update/service';
import type { VersionInfo } from '../update/protocol';

export function AppUpdateSection() {
  const update = useAppUpdate();
  const styles = useStyles(makeStyles);
  const [history, setHistory] = useState<VersionInfo[] | null>(null);
  const [loadingHistory, setLoadingHistory] = useState(false);
  const report = (error: unknown) => showToast(error instanceof Error ? error.message : '更新操作失败，请重试');
  useEffect(() => { checkForUpdates(false).catch(() => undefined); }, []);
  return <>
    <SettingsSection label="当前版本"><SettingsRow label="版本" value={APP_VERSION} /></SettingsSection>
    {!update.enabled ? <View style={styles.content}>
      <Text style={styles.note}>此安装包未配置应用内更新，可前往官网下载最新版本。</Text>
      <SettingsButton variant="secondary" onPress={() => Linking.openURL('https://work.baizhi.cloud/#clients').catch(report)}><SettingsButton.Label>前往下载页面</SettingsButton.Label></SettingsButton>
    </View> : <View style={styles.content}>
      <SettingsButton variant="secondary" disabled={update.checking || update.downloading} onPress={() => checkForUpdates(true).catch(report)}>
        <SettingsButton.Label>{update.checking ? '正在检查更新…' : '检查更新'}</SettingsButton.Label>
      </SettingsButton>
      {update.notice ? <Text style={styles.note}>{update.notice}</Text> : null}
      {update.error ? <Text accessibilityRole="alert" style={styles.error}>{update.error}</Text> : null}
      {update.available ? <>
        <Text style={styles.heading}>新版本 {update.available.version}</Text>
        {update.upgradeNotes.map(info => <View key={info.version} style={styles.group}>
          {update.upgradeNotes.length > 1 ? <Text style={styles.heading}>{info.version}</Text> : null}
          {!info.changelog.items.length ? <Text style={styles.note}>此版本没有单列移动端变更。</Text> : null}
          {info.changelog.items.map((item, index) => <Text key={`${index}:${item}`} style={styles.note}>• {item}</Text>)}
        </View>)}
        <SettingsButton disabled={update.downloading} onPress={() => beginUpdate().catch(report)}>
          <SettingsButton.Label>{Platform.OS === 'ios' ? '前往 App Store 更新' : update.downloadedId ? '打开安装器' : update.downloading ? `正在下载 ${Math.round(update.progress * 100)}%` : '下载并安装更新'}</SettingsButton.Label>
        </SettingsButton>
        {update.downloading ? <SettingsButton variant="ghost" onPress={cancelUpdateDownload}><SettingsButton.Label>取消下载</SettingsButton.Label></SettingsButton> : null}
      </> : null}
      <SettingsButton variant="ghost" disabled={loadingHistory} onPress={() => {
        setLoadingHistory(true);
        loadVersionHistory().then(setHistory).catch(report).finally(() => setLoadingHistory(false));
      }}><SettingsButton.Label>{loadingHistory ? '正在读取日志…' : '最近更新日志'}</SettingsButton.Label></SettingsButton>
      {history ? <Text style={styles.note}>仅展示最近 5 个归档版本中当前平台已发布的记录。</Text> : null}
      {history?.map(info => <View key={info.version} style={styles.group}>
        <Text style={styles.heading}>{info.version}</Text>
        {!info.changelog.items.length ? <Text style={styles.note}>此版本没有单列移动端变更。</Text> : null}
        {info.changelog.items.map((item, index) => <Text key={`${index}:${item}`} style={styles.note}>• {item}</Text>)}
      </View>)}
    </View>}
  </>;
}
const makeStyles = (theme: Theme) => StyleSheet.create({
  content: { marginHorizontal: theme.gutter, marginTop: theme.space.md, gap: theme.space.md },
  group: { gap: theme.space.sm, marginTop: theme.space.md },
  heading: { ...theme.typography.title, color: theme.color.text },
  note: { ...theme.typography.description, color: theme.color.textSecondary },
  error: { ...theme.typography.description, color: theme.color.danger },
});
