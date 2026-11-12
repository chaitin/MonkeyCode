/**
 * [INPUT]: 依赖版本日志、关闭与跳转回调，以及统一原生弹层和设置组件。
 * [OUTPUT]: 导出 AppUpdateSheet，展示新版本提醒并提供稍后或查看更新入口。
 * [POS]: App 装配的更新提醒弹层；不触发下载或安装。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
import React, { useContext } from 'react';
import { StyleSheet, Text, View } from 'react-native';
import { SheetHeightContext } from '../ui/sheet-height';
import { SettingsButton, SettingsScope } from '../ui/settings/controls';
import { useStyles } from '../ui/ThemeProvider';
import type { Theme } from '../ui/theme';
import type { VersionInfo } from '../update/protocol';
import { SheetContent } from './SheetContent';

export function AppUpdateSheet({
  info,
  onClose,
  onViewUpdates,
}: {
  info: VersionInfo;
  onClose(): void;
  onViewUpdates(): void;
}) {
  const styles = useStyles(makeStyles);
  const boundedHost = useContext(SheetHeightContext) !== null;
  return (
    <SettingsScope
      testID="app-update-sheet-scope"
      style={[styles.scope, boundedHost && styles.boundedScope]}
    >
      <SheetContent
        title={`发现新版本 ${info.version}`}
        description="查看更新说明，选择合适的时间升级。"
        testID="app-update-sheet"
        closeTestID="app-update-close"
        onClose={onClose}
      >
        <View style={styles.body}>
          {info.changelog.items.length ? info.changelog.items.slice(0, 3).map((item, index) => (
            <Text key={`${index}:${item}`} style={styles.note}>• {item}</Text>
          )) : <Text style={styles.note}>此版本没有单列移动端变更。</Text>}
          <SettingsButton testID="app-update-view" onPress={onViewUpdates}>
            <SettingsButton.Label>查看更新</SettingsButton.Label>
          </SettingsButton>
          <SettingsButton testID="app-update-later" variant="ghost" onPress={onClose}>
            <SettingsButton.Label>稍后</SettingsButton.Label>
          </SettingsButton>
        </View>
      </SheetContent>
    </SettingsScope>
  );
}

const makeStyles = (theme: Theme) => StyleSheet.create({
  scope: { flex: 0, flexShrink: 1 },
  boundedScope: { flex: 1 },
  body: { gap: theme.space.md, paddingTop: theme.space.sm },
  note: { ...theme.typography.description, color: theme.color.textSecondary },
});
