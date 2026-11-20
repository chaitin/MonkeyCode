/**
 * [INPUT]: 依赖版本日志、关闭回调、统一原生弹层与 update/service 的下载状态。
 * [OUTPUT]: 导出 AppUpdateSheet，展示新版本日志，并按平台提供下载／安装或跳转商店。
 * [POS]: App 装配的更新提醒弹层；Android 只下载，安装由用户再次点击触发。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
import React, { useContext } from 'react';
import { Platform, ScrollView, StyleSheet, Text, useWindowDimensions, View } from 'react-native';
import { SheetHeightContext } from '../ui/sheet-height';
import { SettingsButton, SettingsScope } from '../ui/settings/controls';
import { useStyles } from '../ui/ThemeProvider';
import { showToast } from '../ui/toast';
import type { Theme } from '../ui/theme';
import type { IosChannel, VersionInfo } from '../update/protocol';
import { beginUpdate, cancelUpdateDownload, useAppUpdate } from '../update/service';
import { SheetContent } from './SheetContent';
import { t } from '../i18n';

/** 各平台的按钮文案：商店类只跳转，Android 先下载再安装。 */
export function updateActionLabel(
  platform: string,
  downloading: boolean,
  downloaded: boolean,
  progress: number,
  iosChannel?: IosChannel,
) {
  if (platform === 'harmony') return t('comp.goMarket');
  if (platform === 'ios') return iosChannel === 'testflight' ? t('comp.goTestFlight') : t('comp.goAppStore');
  if (downloading) return t('c7.downloading', { percent: Math.round(progress * 100) });
  if (downloaded) return t('comp.installNew');
  return t('comp.downloadApk');
}

export function AppUpdateSheet({
  info,
  onClose,
}: {
  info: VersionInfo;
  onClose(): void;
}) {
  const styles = useStyles(makeStyles);
  const update = useAppUpdate();
  const boundedHost = useContext(SheetHeightContext) !== null;
  const { height } = useWindowDimensions();
  // 日志全量展示，只限制区域高度：超出就滚动，不截断条目。
  const changelogMaxHeight = Math.min(Math.max(120, height * 0.34), 320);
  // RNOH 返回 'harmony'，Platform.OS 的类型里没有，取成字符串比较。
  const os = String(Platform.OS);
  const store = os === 'ios' || os === 'harmony';
  const downloading = update.downloading;
  const downloaded = !store && Boolean(update.downloadedId);
  const run = () => {
    beginUpdate()
      .then(() => {
        // 跳商店后弹层已完成使命；Android 下载完仍留着，等用户点安装。
        if (store) onClose();
      })
      .catch((error: unknown) =>
        showToast(error instanceof Error ? error.message : t('comp.updateFailed')),
      );
  };
  return (
    <SettingsScope
      testID="app-update-sheet-scope"
      style={[styles.scope, boundedHost && styles.boundedScope]}
    >
      <SheetContent
        title={t('c7.foundVersion', { version: info.version })}
        description={t('comp.releaseNotes')}
        descriptionVariant="section"
        bodyInset="header"
        testID="app-update-sheet"
        closeTestID="app-update-close"
        onClose={onClose}
      >
        <View style={styles.body}>
          <ScrollView
            testID="app-update-changelog"
            style={[styles.changelog, { maxHeight: changelogMaxHeight }]}
            contentContainerStyle={styles.changelogContent}
            nestedScrollEnabled
            // 只有内容超过上限时才需要滚动；短日志保持自然高度。
            showsVerticalScrollIndicator
            // 与 SheetContent 一致：安卓/鸿蒙不回弹，避免内容被拽出面板
            overScrollMode={Platform.OS === 'ios' ? undefined : 'never'}
          >
            {info.changelog.items.length ? info.changelog.items.map((item, index) => (
              <Text key={`${index}:${item}`} style={styles.note}>• {item}</Text>
            )) : <Text style={styles.note}>{t('comp.noMobileChanges')}</Text>}
          </ScrollView>
          {update.error ? (
            <Text accessibilityRole="alert" style={styles.error}>{update.error}</Text>
          ) : null}
          {downloading ? (
            // 下载中把「取消下载」放在进度按钮左侧，同一行，不额外占一行。
            <View style={styles.actions}>
              <SettingsButton
                testID="app-update-cancel"
                variant="ghost"
                style={styles.cancelButton}
                onPress={cancelUpdateDownload}
              >
                <SettingsButton.Label>{t('comp.cancelDownload')}</SettingsButton.Label>
              </SettingsButton>
              <SettingsButton
                testID="app-update-action"
                disabled
                style={styles.actionButton}
              >
                <SettingsButton.Label>
                  {updateActionLabel(os, downloading, downloaded, update.progress, info.ios?.channel)}
                </SettingsButton.Label>
              </SettingsButton>
            </View>
          ) : (
            <SettingsButton
              testID="app-update-action"
              onPress={run}
            >
              <SettingsButton.Label>
                {updateActionLabel(os, downloading, downloaded, update.progress, info.ios?.channel)}
              </SettingsButton.Label>
            </SettingsButton>
          )}
        </View>
      </SheetContent>
    </SettingsScope>
  );
}

const makeStyles = (theme: Theme) => StyleSheet.create({
  scope: { flex: 0, flexShrink: 1 },
  boundedScope: { flex: 1 },
  body: { gap: theme.space.md, paddingTop: theme.space.sm },
  // 下载中：取消在左、进度在右，单行排列；进度按钮占剩余宽度。
  actions: { flexDirection: 'row', alignItems: 'stretch', gap: theme.space.sm },
  cancelButton: { flexShrink: 0 },
  actionButton: { flex: 1, minWidth: 0 },
  changelog: { flexGrow: 0, flexShrink: 1 },
  changelogContent: { gap: theme.space.md },
  note: { ...theme.typography.description, color: theme.color.textSecondary },
  error: { ...theme.typography.description, color: theme.color.danger },
});
